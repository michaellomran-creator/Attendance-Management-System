from datetime import date, datetime, time, timedelta, timezone
import logging
from typing import Optional
import uuid
from zoneinfo import ZoneInfo

logger = logging.getLogger(__name__)

from sqlalchemy import and_, or_, select
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.exceptions import (
    AppException,
    ConflictError,
    ForbiddenError,
    NotFoundError,
    TooManyRequestsError,
    UnauthorizedError,
    ValidationError,
)
from app.core.security import rate_limiter, verify_secret
from app.models.attendance import (
    AttendanceEvent,
    AttendanceSession,
    AttendanceSummary,
    AttendanceTerminal,
    BreakRecord,
)
from app.models.employee import Employee, EmployeeCredential
from app.models.organization import Location, Organization, OrganizationSettings
from app.models.shift import Shift, ShiftAssignment, ShiftPolicy
from app.schemas.attendance import (
    PortalAttendanceRequest,
    PortalContextOut,
    PortalShiftOptionOut,
    TerminalPunchResponse,
)
from app.services.audit_service import record_audit_log


def _org_zone(tz_name: str) -> ZoneInfo:
    """Resolve an organization IANA timezone with safe fallback to UTC on invalid values."""
    try:
        return ZoneInfo(tz_name)
    except Exception:
        logger.warning("Invalid organization timezone %r encountered; falling back to UTC", tz_name)
        return ZoneInfo("UTC")


def resolve_organization_timezone(
    db: Session, organization_id: uuid.UUID
) -> ZoneInfo:
    """Resolve the authoritative IANA timezone for an organization."""
    org = db.get(Organization, organization_id)
    tz_name = org.timezone if org and org.timezone else "Africa/Addis_Ababa"
    return _org_zone(tz_name)


def organization_local_today(
    db: Session,
    organization_id: uuid.UUID,
    *,
    now_utc: Optional[datetime] = None,
) -> tuple[date, ZoneInfo]:
    """Return (local_today, tz) for an organization based on now_utc."""
    tz = resolve_organization_timezone(db, organization_id)
    current = now_utc or datetime.now(timezone.utc)
    if current.tzinfo is None:
        current = current.replace(tzinfo=timezone.utc)
    return current.astimezone(tz).date(), tz


def _as_utc(dt: datetime) -> datetime:
    """Normalize a naive (SQLite-read) or aware datetime to UTC."""
    return dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt.astimezone(timezone.utc)


def validate_session_breaks_within_window(
    db: Session,
    *,
    session_id: uuid.UUID,
    check_in_utc: datetime,
    check_out_utc: Optional[datetime],
) -> None:
    """Ensure all session breaks fall within the corrected [check_in_utc, check_out_utc] interval."""
    breaks = (
        db.execute(select(BreakRecord).where(BreakRecord.session_id == session_id))
        .scalars()
        .all()
    )
    for br in breaks:
        b_start = _as_utc(br.break_start_at)
        if b_start < check_in_utc:
            raise ValidationError(
                "Corrected check-in time cannot be later than a recorded break start time"
            )
        if check_out_utc is not None:
            if br.is_open and check_out_utc < b_start:
                raise ValidationError(
                    "Corrected check-out time cannot be earlier than an open break start time"
                )
            if br.break_end_at is not None and _as_utc(br.break_end_at) > check_out_utc:
                raise ValidationError(
                    "Corrected check-out time cannot be earlier than a recorded break end time"
                )


def evaluate_check_in_lateness(
    shift: Optional[Shift],
    work_date: date,
    check_in_utc: datetime,
    tz: ZoneInfo,
) -> tuple[bool, int, str]:
    """Compute lateness flag, minutes late, and initial status using shift grace rules."""
    if not shift:
        return False, 0, "present"
    start_utc, _ = _shift_window_utc(shift, work_date, tz)
    deadline = start_utc + timedelta(minutes=shift.grace_period_minutes)
    if check_in_utc > deadline:
        late_minutes = max(1, int((check_in_utc - start_utc).total_seconds() // 60))
        return True, late_minutes, "late"
    return False, 0, "on_time"


def recalculate_session_completion(
    db: Session,
    *,
    session: AttendanceSession,
    check_in_utc: datetime,
    check_out_utc: datetime,
    tz: ZoneInfo,
    org_settings: Optional[OrganizationSettings],
    shift: Optional[Shift],
    policy: Optional[ShiftPolicy],
) -> None:
    """Apply break closure, gross/net/break/early-departure/overtime math to a closed session."""
    open_break = (
        db.execute(
            select(BreakRecord).where(
                BreakRecord.session_id == session.id,
                BreakRecord.is_open.is_(True),
            )
        )
        .scalars()
        .first()
    )
    if open_break:
        open_break_start = _as_utc(open_break.break_start_at)
        if check_out_utc < open_break_start:
            raise ValidationError(
                "Check-out time cannot be earlier than an open break start time"
            )
        open_break.break_end_at = check_out_utc
        open_break.duration_minutes = max(
            0, int((check_out_utc - open_break_start).total_seconds() // 60)
        )
        open_break.is_open = False

    breaks = (
        db.execute(select(BreakRecord).where(BreakRecord.session_id == session.id))
        .scalars()
        .all()
    )
    total_break_minutes = sum(b.duration_minutes for b in breaks)
    gross_minutes = max(0, int((check_out_utc - check_in_utc).total_seconds() // 60))

    if policy and policy.auto_deduct_break and total_break_minutes == 0 and shift:
        if gross_minutes > shift.break_duration_minutes:
            total_break_minutes = shift.break_duration_minutes

    net_minutes = max(0, gross_minutes - total_break_minutes)

    is_early = False
    early_minutes = 0
    overtime_minutes = 0
    overtime_approved = False

    expected_minutes = (
        shift.expected_work_minutes
        if shift
        else (org_settings.default_expected_work_minutes if org_settings else 480)
    )
    overtime_threshold = shift.overtime_threshold_minutes if shift else 30

    if shift:
        _, shift_end_utc = _shift_window_utc(shift, session.work_date, tz)
        early_limit = shift_end_utc - timedelta(
            minutes=shift.early_departure_threshold_minutes
        )
        if check_out_utc < early_limit:
            is_early = True
            early_minutes = max(1, int((shift_end_utc - check_out_utc).total_seconds() // 60))

    overtime_eligible = (
        policy.overtime_eligible
        if policy
        else (org_settings.overtime_enabled if org_settings else True)
    )
    if overtime_eligible and net_minutes > expected_minutes + overtime_threshold:
        overtime_minutes = net_minutes - expected_minutes
        requires_approval = (
            policy.overtime_requires_approval
            if policy
            else (org_settings.overtime_requires_approval if org_settings else True)
        )
        overtime_approved = not requires_approval

    final_status = "late" if session.is_late else "present"
    if is_early and not session.is_late:
        final_status = "early_departure"
    elif overtime_minutes > 0 and not session.is_late:
        final_status = "overtime"

    session.check_in_at = check_in_utc
    session.check_out_at = check_out_utc
    session.is_open = False
    session.gross_minutes = gross_minutes
    session.break_minutes = total_break_minutes
    session.net_minutes = net_minutes
    session.is_early_departure = is_early
    session.early_departure_minutes = early_minutes
    session.overtime_minutes = overtime_minutes
    session.overtime_approved = overtime_approved
    session.status = final_status


def recalculate_attendance_session(
    db: Session,
    *,
    session: AttendanceSession,
    check_in_utc: datetime,
    check_out_utc: Optional[datetime],
) -> None:
    """Recalculate lateness, break, duration, overtime, and status on an AttendanceSession."""
    org = db.get(Organization, session.organization_id)
    org_settings = (
        db.execute(
            select(OrganizationSettings).where(
                OrganizationSettings.organization_id == session.organization_id
            )
        )
        .scalars()
        .first()
    )
    tz = _org_zone(org.timezone if org and org.timezone else "Africa/Addis_Ababa")
    shift = db.get(Shift, session.shift_id) if session.shift_id else None
    policy = (
        db.execute(select(ShiftPolicy).where(ShiftPolicy.shift_id == shift.id))
        .scalars()
        .first()
        if shift
        else None
    )

    is_late, late_minutes, check_in_status = evaluate_check_in_lateness(
        shift, session.work_date, check_in_utc, tz
    )
    session.check_in_at = check_in_utc
    session.is_late = is_late
    session.late_minutes = late_minutes

    if check_out_utc is None:
        session.check_out_at = None
        session.is_open = True
        session.gross_minutes = 0
        session.net_minutes = 0
        session.is_early_departure = False
        session.early_departure_minutes = 0
        session.overtime_minutes = 0
        session.overtime_approved = False
        session.status = check_in_status
        return

    recalculate_session_completion(
        db,
        session=session,
        check_in_utc=check_in_utc,
        check_out_utc=check_out_utc,
        tz=tz,
        org_settings=org_settings,
        shift=shift,
        policy=policy,
    )


def _list_active_shifts_for_date(
    db: Session,
    *,
    organization_id: uuid.UUID,
    employee: Employee,
    target_date: date,
) -> list[Shift]:
    """Return active assigned shifts for an employee on target_date in precedence order."""
    shifts: list[Shift] = []
    seen_ids: set[uuid.UUID] = set()

    emp_assignments = (
        db.execute(
            select(ShiftAssignment)
            .where(
                ShiftAssignment.organization_id == organization_id,
                ShiftAssignment.employee_id == employee.id,
                ShiftAssignment.effective_from <= target_date,
                or_(
                    ShiftAssignment.effective_to.is_(None),
                    ShiftAssignment.effective_to >= target_date,
                ),
            )
            .order_by(ShiftAssignment.is_temporary.desc(), ShiftAssignment.effective_from.desc())
        )
        .scalars()
        .all()
    )
    for assignment in emp_assignments:
        shift = db.get(Shift, assignment.shift_id)
        if shift and shift.is_active and shift.id not in seen_ids:
            seen_ids.add(shift.id)
            shifts.append(shift)

    if employee.department_id:
        dept_assignments = (
            db.execute(
                select(ShiftAssignment)
                .where(
                    ShiftAssignment.organization_id == organization_id,
                    ShiftAssignment.department_id == employee.department_id,
                    ShiftAssignment.employee_id.is_(None),
                    ShiftAssignment.effective_from <= target_date,
                    or_(
                        ShiftAssignment.effective_to.is_(None),
                        ShiftAssignment.effective_to >= target_date,
                    ),
                )
                .order_by(ShiftAssignment.effective_from.desc())
            )
            .scalars()
            .all()
        )
        for assignment in dept_assignments:
            shift = db.get(Shift, assignment.shift_id)
            if shift and shift.is_active and shift.id not in seen_ids:
                seen_ids.add(shift.id)
                shifts.append(shift)

    return shifts


def resolve_employee_shift(
    db: Session,
    *,
    organization_id: uuid.UUID,
    employee: Employee,
    target_date: date,
) -> Optional[Shift]:
    """Resolve primary active shift: individual assignment > department assignment."""
    shifts = _list_active_shifts_for_date(
        db,
        organization_id=organization_id,
        employee=employee,
        target_date=target_date,
    )
    return shifts[0] if shifts else None


def resolve_employee_shift_for_punch(
    db: Session,
    *,
    organization_id: uuid.UUID,
    employee: Employee,
    now_utc: datetime,
    tz: ZoneInfo,
) -> tuple[Optional[Shift], date]:
    """Resolve the active shift whose permitted window contains now_utc."""
    curr_date = now_utc.astimezone(tz).date()
    prev_date = curr_date - timedelta(days=1)

    for shift in _list_active_shifts_for_date(
        db, organization_id=organization_id, employee=employee, target_date=prev_date
    ):
        if shift.crosses_midnight:
            prev_start_utc, prev_end_utc = _shift_window_utc(shift, prev_date, tz)
            if prev_start_utc <= now_utc < prev_end_utc:
                return shift, prev_date

    for shift in _list_active_shifts_for_date(
        db, organization_id=organization_id, employee=employee, target_date=curr_date
    ):
        curr_start_utc, curr_end_utc = _shift_window_utc(shift, curr_date, tz)
        if curr_start_utc <= now_utc < curr_end_utc:
            return shift, curr_date

    return None, curr_date


def _shift_window_utc(
    shift: Shift, work_date: date, tz: ZoneInfo
) -> tuple[datetime, datetime]:
    start_local = datetime.combine(work_date, shift.start_time, tzinfo=tz)
    end_date = work_date + timedelta(days=1) if shift.crosses_midnight else work_date
    end_local = datetime.combine(end_date, shift.end_time, tzinfo=tz)
    return start_local.astimezone(timezone.utc), end_local.astimezone(timezone.utc)


def _ensure_employee_active(employee: Employee) -> None:
    if employee.employment_status != "active":
        raise ForbiddenError(
            f"Employee status is '{employee.employment_status}' and cannot record attendance."
        )


def _verify_employee_secret(
    db: Session,
    *,
    organization_id: uuid.UUID,
    employee_code: str,
    secret: str,
    mode: str = "pin",
) -> Employee:
    label = "PIN" if mode == "pin" else "password"
    rate_key = f"{mode}:{organization_id}:{employee_code.strip().upper()}"
    if not rate_limiter.check_and_record(
        rate_key, settings.PIN_MAX_FAILED_ATTEMPTS * 2, 60
    ):
        raise TooManyRequestsError(
            f"Too many {label} attempts. Please wait before trying again."
        )

    employee = (
        db.execute(
            select(Employee).where(
                Employee.organization_id == organization_id,
                Employee.employee_code == employee_code.strip(),
            )
        )
        .scalars()
        .first()
    )
    # Generic error message so we never reveal whether an employee ID exists
    generic_error = f"Invalid employee ID or {label}"

    if not employee:
        raise UnauthorizedError(generic_error)

    cred = (
        db.execute(
            select(EmployeeCredential).where(
                EmployeeCredential.employee_id == employee.id,
                EmployeeCredential.organization_id == organization_id,
            )
        )
        .scalars()
        .first()
    )
    now = datetime.now(timezone.utc)
    if not cred or not cred.is_active:
        raise UnauthorizedError(generic_error)

    if cred.locked_until and _as_utc(cred.locked_until) > now:
        lock_subject = "PIN" if mode == "pin" else "Password"
        raise TooManyRequestsError(
            f"{lock_subject} temporarily locked due to failed attempts. Contact your administrator."
        )

    stored_hash = cred.pin_hash if mode == "pin" else cred.password_hash
    if not stored_hash or not verify_secret(secret, stored_hash):
        cred.failed_attempts += 1
        if cred.failed_attempts >= settings.PIN_MAX_FAILED_ATTEMPTS:
            cred.locked_until = now + timedelta(minutes=settings.PIN_LOCKOUT_MINUTES)
        db.commit()
        raise UnauthorizedError(generic_error)

    _ensure_employee_active(employee)

    cred.failed_attempts = 0
    cred.locked_until = None
    rate_limiter.reset(rate_key)
    return employee


def _verify_employee_pin(
    db: Session,
    *,
    organization_id: uuid.UUID,
    employee_code: str,
    pin: str,
) -> Employee:
    return _verify_employee_secret(
        db,
        organization_id=organization_id,
        employee_code=employee_code,
        secret=pin,
        mode="pin",
    )


def _resolve_terminal_organization(
    db: Session,
    *,
    terminal: AttendanceTerminal,
    requested_slug: Optional[str] = None,
) -> Organization:
    org = db.get(Organization, terminal.organization_id)
    if not org:
        raise NotFoundError("Organization not found")
    if org.status != "active":
        raise ForbiddenError("This organization is currently inactive or suspended.")
    if requested_slug is not None and requested_slug.strip().lower() != org.slug:
        raise ForbiddenError("Terminal is not authorized for the requested organization.")
    return org


def _effective_shift_work_date(
    shift: Shift, tz: ZoneInfo, now: datetime
) -> date:
    """Resolve local work_date for a shift, mapping post-midnight punches inside [prev_start, prev_end) to prev_date."""
    work_date = now.astimezone(tz).date()
    if shift.crosses_midnight:
        prev_date = work_date - timedelta(days=1)
        prev_start_utc, prev_end_utc = _shift_window_utc(shift, prev_date, tz)
        if prev_start_utc <= now < prev_end_utc:
            return prev_date
    return work_date


def _ensure_employee_assigned_to_shift(
    db: Session,
    *,
    organization_id: uuid.UUID,
    employee: Employee,
    shift_id: uuid.UUID,
    target_date: date,
    for_manager_review: bool = False,
) -> Shift:
    shift = db.get(Shift, shift_id)
    if not shift or shift.organization_id != organization_id:
        raise NotFoundError("Selected shift not found for this organization.")
    if not shift.is_active:
        raise ForbiddenError("Selected shift is inactive.")

    owner_filter = (
        or_(
            ShiftAssignment.employee_id == employee.id,
            and_(
                ShiftAssignment.department_id == employee.department_id,
                ShiftAssignment.employee_id.is_(None),
            ),
        )
        if employee.department_id
        else ShiftAssignment.employee_id == employee.id
    )
    assignment = (
        db.execute(
            select(ShiftAssignment).where(
                ShiftAssignment.organization_id == organization_id,
                ShiftAssignment.shift_id == shift.id,
                ShiftAssignment.effective_from <= target_date,
                or_(
                    ShiftAssignment.effective_to.is_(None),
                    ShiftAssignment.effective_to >= target_date,
                ),
                owner_filter,
            )
        )
        .scalars()
        .first()
    )
    if not assignment:
        msg = (
            "Employee is not assigned to the selected shift for this work date."
            if for_manager_review
            else "You are not assigned to the selected shift."
        )
        raise ForbiddenError(msg)
    return shift


def get_portal_context(
    db: Session,
    *,
    terminal: AttendanceTerminal,
    requested_slug: Optional[str] = None,
) -> PortalContextOut:
    org = _resolve_terminal_organization(
        db, terminal=terminal, requested_slug=requested_slug
    )
    loc = db.get(Location, terminal.location_id) if terminal.location_id else None
    shifts = (
        db.execute(
            select(Shift)
            .where(Shift.organization_id == org.id, Shift.is_active.is_(True))
            .order_by(Shift.start_time.asc(), Shift.name.asc())
        )
        .scalars()
        .all()
    )
    return PortalContextOut(
        organization_name=org.name,
        organization_slug=org.slug,
        organization_timezone=org.timezone,
        terminal_name=terminal.name,
        location_name=loc.name if loc else None,
        shifts=[
            PortalShiftOptionOut(
                id=s.id,
                name=s.name,
                shift_type=s.shift_type,
                start_time=s.start_time.strftime("%H:%M"),
                end_time=s.end_time.strftime("%H:%M"),
                crosses_midnight=s.crosses_midnight,
            )
            for s in shifts
        ],
        server_time_utc=datetime.now(timezone.utc),
    )


def _upsert_daily_summary(
    db: Session,
    *,
    organization_id: uuid.UUID,
    employee_id: uuid.UUID,
    summary_date: date,
) -> None:
    sessions = (
        db.execute(
            select(AttendanceSession).where(
                AttendanceSession.organization_id == organization_id,
                AttendanceSession.employee_id == employee_id,
                AttendanceSession.work_date == summary_date,
            )
        )
        .scalars()
        .all()
    )
    if not sessions:
        return

    total_gross = sum(s.gross_minutes for s in sessions)
    total_break = sum(s.break_minutes for s in sessions)
    total_net = sum(s.net_minutes for s in sessions)
    total_ot = sum(s.overtime_minutes for s in sessions)
    late_mins = sum(s.late_minutes for s in sessions)

    # Determine primary status
    statuses = {s.status for s in sessions}
    if "late" in statuses:
        primary = "late"
    elif "incomplete" in statuses:
        primary = "incomplete"
    elif "overtime" in statuses:
        primary = "overtime"
    elif "early_departure" in statuses:
        primary = "early_departure"
    else:
        primary = sessions[0].status

    summary = (
        db.execute(
            select(AttendanceSummary).where(
                AttendanceSummary.organization_id == organization_id,
                AttendanceSummary.employee_id == employee_id,
                AttendanceSummary.summary_date == summary_date,
            )
        )
        .scalars()
        .first()
    )
    if summary:
        summary.primary_status = primary
        summary.total_gross_minutes = total_gross
        summary.total_break_minutes = total_break
        summary.total_net_minutes = total_net
        summary.total_overtime_minutes = total_ot
        summary.late_minutes = late_mins
    else:
        db.add(
            AttendanceSummary(
                organization_id=organization_id,
                employee_id=employee_id,
                summary_date=summary_date,
                primary_status=primary,
                total_gross_minutes=total_gross,
                total_break_minutes=total_break,
                total_net_minutes=total_net,
                total_overtime_minutes=total_ot,
                late_minutes=late_mins,
            )
        )


def perform_check_in(
    db: Session,
    *,
    organization_id: uuid.UUID,
    employee_code: str,
    pin: Optional[str] = None,
    password: Optional[str] = None,
    verified_employee: Optional[Employee] = None,
    selected_shift: Optional[Shift] = None,
    terminal: Optional[AttendanceTerminal] = None,
    location_id: Optional[uuid.UUID] = None,
    source: str = "terminal_pin",
    now_utc: Optional[datetime] = None,
) -> TerminalPunchResponse:
    now = now_utc or datetime.now(timezone.utc)
    if verified_employee is not None:
        employee = verified_employee
        _ensure_employee_active(employee)
    elif password is not None:
        employee = _verify_employee_secret(
            db,
            organization_id=organization_id,
            employee_code=employee_code,
            secret=password,
            mode="password",
        )
    else:
        if not pin:
            raise UnauthorizedError("PIN is required")
        employee = _verify_employee_pin(
            db, organization_id=organization_id, employee_code=employee_code, pin=pin
        )

    # Prevent duplicate open sessions
    open_session = (
        db.execute(
            select(AttendanceSession).where(
                AttendanceSession.organization_id == organization_id,
                AttendanceSession.employee_id == employee.id,
                AttendanceSession.is_open.is_(True),
            )
        )
        .scalars()
        .first()
    )
    if open_session:
        raise ConflictError(
            "You already have an active check-in session. Please check out first."
        )

    org = db.get(Organization, organization_id)
    org_settings = (
        db.execute(
            select(OrganizationSettings).where(
                OrganizationSettings.organization_id == organization_id
            )
        )
        .scalars()
        .first()
    )
    tz = _org_zone(org.timezone if org and org.timezone else "Africa/Addis_Ababa")
    if selected_shift is not None:
        shift = selected_shift
        work_date = _effective_shift_work_date(shift, tz, now)
    else:
        shift, work_date = resolve_employee_shift_for_punch(
            db,
            organization_id=organization_id,
            employee=employee,
            now_utc=now,
            tz=tz,
        )

    is_late, late_minutes, status_label = evaluate_check_in_lateness(
        shift, work_date, now, tz
    )

    effective_location_id = (
        terminal.location_id if terminal and terminal.location_id else location_id or employee.location_id
    )

    session = AttendanceSession(
        organization_id=organization_id,
        employee_id=employee.id,
        shift_id=shift.id if shift else None,
        location_id=effective_location_id,
        terminal_id=terminal.id if terminal else None,
        work_date=work_date,
        check_in_at=now,
        status=status_label,
        is_open=True,
        is_late=is_late,
        late_minutes=late_minutes,
    )
    db.add(session)
    db.flush()

    event = AttendanceEvent(
        organization_id=organization_id,
        session_id=session.id,
        employee_id=employee.id,
        location_id=effective_location_id,
        terminal_id=terminal.id if terminal else None,
        event_type="check_in",
        event_timestamp=now,
        source=source,
        metadata_json={"status": status_label, "late_minutes": late_minutes},
    )
    db.add(event)
    if terminal:
        terminal.last_seen_at = now

    _upsert_daily_summary(
        db, organization_id=organization_id, employee_id=employee.id, summary_date=work_date
    )
    db.commit()

    full_name = f"{employee.first_name} {employee.last_name}"
    return TerminalPunchResponse(
        action="check_in",
        employee_name=full_name,
        employee_code=employee.employee_code,
        recorded_at_utc=now,
        status=status_label,
        message=f"Check-in recorded for {full_name}",
        session_id=session.id,
    )


def perform_check_out(
    db: Session,
    *,
    organization_id: uuid.UUID,
    employee_code: str,
    pin: Optional[str] = None,
    password: Optional[str] = None,
    verified_employee: Optional[Employee] = None,
    expected_shift_id: Optional[uuid.UUID] = None,
    terminal: Optional[AttendanceTerminal] = None,
    source: str = "terminal_pin",
    now_utc: Optional[datetime] = None,
) -> TerminalPunchResponse:
    now = now_utc or datetime.now(timezone.utc)
    if verified_employee is not None:
        employee = verified_employee
        _ensure_employee_active(employee)
    elif password is not None:
        employee = _verify_employee_secret(
            db,
            organization_id=organization_id,
            employee_code=employee_code,
            secret=password,
            mode="password",
        )
    else:
        if not pin:
            raise UnauthorizedError("PIN is required")
        employee = _verify_employee_pin(
            db, organization_id=organization_id, employee_code=employee_code, pin=pin
        )

    open_session = (
        db.execute(
            select(AttendanceSession)
            .where(
                AttendanceSession.organization_id == organization_id,
                AttendanceSession.employee_id == employee.id,
                AttendanceSession.is_open.is_(True),
            )
            .order_by(AttendanceSession.check_in_at.desc())
        )
        .scalars()
        .first()
    )
    if not open_session:
        raise ConflictError("No active check-in session found. Please check in first.")
    if expected_shift_id is not None and open_session.shift_id != expected_shift_id:
        raise ForbiddenError("Selected shift does not match your active check-in shift.")

    org = db.get(Organization, organization_id)
    org_settings = (
        db.execute(
            select(OrganizationSettings).where(
                OrganizationSettings.organization_id == organization_id
            )
        )
        .scalars()
        .first()
    )
    tz = _org_zone(org.timezone if org and org.timezone else "Africa/Addis_Ababa")

    shift = db.get(Shift, open_session.shift_id) if open_session.shift_id else None
    policy = (
        db.execute(select(ShiftPolicy).where(ShiftPolicy.shift_id == shift.id))
        .scalars()
        .first()
        if shift
        else None
    )

    recalculate_session_completion(
        db,
        session=open_session,
        check_in_utc=_as_utc(open_session.check_in_at),
        check_out_utc=now,
        tz=tz,
        org_settings=org_settings,
        shift=shift,
        policy=policy,
    )

    db.add(
        AttendanceEvent(
            organization_id=organization_id,
            session_id=open_session.id,
            employee_id=employee.id,
            location_id=open_session.location_id,
            terminal_id=terminal.id if terminal else None,
            event_type="check_out",
            event_timestamp=now,
            source=source,
            metadata_json={
                "gross_minutes": open_session.gross_minutes,
                "break_minutes": open_session.break_minutes,
                "net_minutes": open_session.net_minutes,
                "overtime_minutes": open_session.overtime_minutes,
            },
        )
    )
    if terminal:
        terminal.last_seen_at = now

    _upsert_daily_summary(
        db,
        organization_id=organization_id,
        employee_id=employee.id,
        summary_date=open_session.work_date,
    )
    db.commit()

    full_name = f"{employee.first_name} {employee.last_name}"
    return TerminalPunchResponse(
        action="check_out",
        employee_name=full_name,
        employee_code=employee.employee_code,
        recorded_at_utc=now,
        status=open_session.status,
        message=f"Check-out recorded for {full_name}",
        session_id=open_session.id,
        gross_minutes=open_session.gross_minutes,
        break_minutes=open_session.break_minutes,
        net_minutes=open_session.net_minutes,
    )


def _build_session_snapshot(session: AttendanceSession) -> dict:
    """Capture immutable audit snapshot of an AttendanceSession before/after resolution."""
    return {
        "work_date": session.work_date.isoformat(),
        "shift_id": str(session.shift_id) if session.shift_id else None,
        "check_in_at": _as_utc(session.check_in_at).isoformat(),
        "check_out_at": _as_utc(session.check_out_at).isoformat()
        if session.check_out_at is not None
        else None,
        "status": session.status,
        "is_open": session.is_open,
        "is_late": session.is_late,
        "late_minutes": session.late_minutes,
        "is_early_departure": session.is_early_departure,
        "early_departure_minutes": session.early_departure_minutes,
        "gross_minutes": session.gross_minutes,
        "break_minutes": session.break_minutes,
        "net_minutes": session.net_minutes,
        "overtime_minutes": session.overtime_minutes,
        "overtime_approved": session.overtime_approved,
    }


def _load_and_authorize_manager_session(
    db: Session,
    *,
    organization_id: uuid.UUID,
    session_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    allowed_department_ids: Optional[set[uuid.UUID]] = None,
    lock_row: bool = False,
) -> tuple[AttendanceSession, Employee]:
    """Load an AttendanceSession and enforce tenant, self-action, and department scope rules."""
    if lock_row:
        session = (
            db.execute(
                select(AttendanceSession)
                .where(AttendanceSession.id == session_id)
                .execution_options(populate_existing=True)
                .with_for_update()
            )
            .scalars()
            .first()
        )
    else:
        session = db.get(AttendanceSession, session_id)
    if not session or session.organization_id != organization_id:
        raise NotFoundError("Attendance session not found")

    employee = db.get(Employee, session.employee_id)
    if not employee or employee.organization_id != organization_id:
        raise NotFoundError("Employee not found for attendance session")

    if employee.user_id and employee.user_id == actor_user_id:
        raise ForbiddenError("You cannot resolve or modify your own attendance session.")

    if allowed_department_ids is not None:
        if not employee.department_id or employee.department_id not in allowed_department_ids:
            raise ForbiddenError(
                "Not authorized to manage attendance sessions for this department."
            )

    return session, employee


def resolve_open_session_by_manager(
    db: Session,
    *,
    organization_id: uuid.UUID,
    session_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_email: Optional[str],
    check_out_utc: datetime,
    reason: str,
    allowed_department_ids: Optional[set[uuid.UUID]] = None,
) -> AttendanceSession:
    """Resolve an employee's open attendance session with an explicit UTC check-out time."""
    cleaned_reason = reason.strip()
    if not cleaned_reason:
        raise ValidationError("Resolution reason is required")

    try:
        session, employee = _load_and_authorize_manager_session(
            db,
            organization_id=organization_id,
            session_id=session_id,
            actor_user_id=actor_user_id,
            allowed_department_ids=allowed_department_ids,
            lock_row=True,
        )
        if not session.is_open:
            raise ConflictError("Attendance session is already resolved.")

        check_in_utc = _as_utc(session.check_in_at)
        resolved_out = _as_utc(check_out_utc)
        if resolved_out < check_in_utc:
            raise ValidationError("Check-out time cannot be earlier than check-in time.")

        validate_session_breaks_within_window(
            db,
            session_id=session.id,
            check_in_utc=check_in_utc,
            check_out_utc=resolved_out,
        )

        original_values = _build_session_snapshot(session)
        now = datetime.now(timezone.utc)
        recalculate_attendance_session(
            db,
            session=session,
            check_in_utc=check_in_utc,
            check_out_utc=resolved_out,
        )
        updated_values = _build_session_snapshot(session)
        db.add(
            AttendanceEvent(
                organization_id=organization_id,
                session_id=session.id,
                employee_id=employee.id,
                location_id=session.location_id,
                event_type="manager_resolution",
                event_timestamp=now,
                source="admin_resolution",
                metadata_json={
                    "actor_user_id": str(actor_user_id),
                    "actor_email": actor_email,
                    "reason": cleaned_reason,
                    "original_values": original_values,
                    "updated_values": updated_values,
                },
            )
        )
        _upsert_daily_summary(
            db,
            organization_id=organization_id,
            employee_id=employee.id,
            summary_date=session.work_date,
        )
        record_audit_log(
            db,
            action="attendance_session.resolved",
            entity_type="attendance_session",
            entity_id=str(session.id),
            organization_id=organization_id,
            actor_user_id=actor_user_id,
            actor_email=actor_email,
            reason=cleaned_reason,
            metadata={
                "employee_id": str(employee.id),
                "employee_code": employee.employee_code,
                "original_values": original_values,
                "updated_values": updated_values,
            },
        )
        db.commit()
    except Exception:
        db.rollback()
        raise

    db.refresh(session)
    return session


def assign_shift_to_unlinked_session_by_manager(
    db: Session,
    *,
    organization_id: uuid.UUID,
    session_id: uuid.UUID,
    shift_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_email: Optional[str],
    reason: str,
    allowed_department_ids: Optional[set[uuid.UUID]] = None,
) -> AttendanceSession:
    """Link an unlinked session (shift_id=None) to an assigned same-org shift and recalculate."""
    cleaned_reason = reason.strip()
    if not cleaned_reason:
        raise ValidationError("Review reason is required")

    try:
        session, employee = _load_and_authorize_manager_session(
            db,
            organization_id=organization_id,
            session_id=session_id,
            actor_user_id=actor_user_id,
            allowed_department_ids=allowed_department_ids,
            lock_row=True,
        )
        if session.shift_id is not None:
            raise ConflictError("Attendance session is already linked to a shift.")

        shift = _ensure_employee_assigned_to_shift(
            db,
            organization_id=organization_id,
            employee=employee,
            shift_id=shift_id,
            target_date=session.work_date,
            for_manager_review=True,
        )

        original_values = _build_session_snapshot(session)
        now = datetime.now(timezone.utc)
        check_in_utc = _as_utc(session.check_in_at)
        check_out_utc = _as_utc(session.check_out_at) if session.check_out_at is not None else None
        session.shift_id = shift.id
        recalculate_attendance_session(
            db,
            session=session,
            check_in_utc=check_in_utc,
            check_out_utc=check_out_utc,
        )
        updated_values = _build_session_snapshot(session)
        db.add(
            AttendanceEvent(
                organization_id=organization_id,
                session_id=session.id,
                employee_id=employee.id,
                location_id=session.location_id,
                event_type="shift_assigned",
                event_timestamp=now,
                source="admin_review",
                metadata_json={
                    "actor_user_id": str(actor_user_id),
                    "actor_email": actor_email,
                    "shift_id": str(shift.id),
                    "shift_name": shift.name,
                    "reason": cleaned_reason,
                    "original_values": original_values,
                    "updated_values": updated_values,
                },
            )
        )
        _upsert_daily_summary(
            db,
            organization_id=organization_id,
            employee_id=employee.id,
            summary_date=session.work_date,
        )
        record_audit_log(
            db,
            action="attendance_session.shift_assigned",
            entity_type="attendance_session",
            entity_id=str(session.id),
            organization_id=organization_id,
            actor_user_id=actor_user_id,
            actor_email=actor_email,
            reason=cleaned_reason,
            metadata={
                "employee_id": str(employee.id),
                "employee_code": employee.employee_code,
                "shift_id": str(shift.id),
                "shift_name": shift.name,
                "original_values": original_values,
                "updated_values": updated_values,
            },
        )
        db.commit()
    except Exception:
        db.rollback()
        raise

    db.refresh(session)
    return session


def start_employee_break(
    db: Session,
    *,
    organization_id: uuid.UUID,
    employee: Employee,
    now_utc: Optional[datetime] = None,
) -> BreakRecord:
    _ensure_employee_active(employee)
    now = now_utc or datetime.now(timezone.utc)
    org_settings = (
        db.execute(
            select(OrganizationSettings).where(
                OrganizationSettings.organization_id == organization_id
            )
        )
        .scalars()
        .first()
    )
    if org_settings and not org_settings.break_tracking_enabled:
        raise ForbiddenError("Break tracking is disabled for this organization")

    open_session = (
        db.execute(
            select(AttendanceSession).where(
                AttendanceSession.organization_id == organization_id,
                AttendanceSession.employee_id == employee.id,
                AttendanceSession.is_open.is_(True),
            )
        )
        .scalars()
        .first()
    )
    if not open_session:
        raise ConflictError("Cannot start a break without an active check-in session")

    existing_open_break = (
        db.execute(
            select(BreakRecord).where(
                BreakRecord.session_id == open_session.id,
                BreakRecord.is_open.is_(True),
            )
        )
        .scalars()
        .first()
    )
    if existing_open_break:
        raise ConflictError("A break is already in progress")

    brk = BreakRecord(
        organization_id=organization_id,
        session_id=open_session.id,
        employee_id=employee.id,
        break_start_at=now,
        is_open=True,
    )
    db.add(brk)
    db.add(
        AttendanceEvent(
            organization_id=organization_id,
            session_id=open_session.id,
            employee_id=employee.id,
            event_type="break_start",
            event_timestamp=now,
            source="web_employee",
        )
    )
    db.commit()
    db.refresh(brk)
    return brk


def end_employee_break(
    db: Session,
    *,
    organization_id: uuid.UUID,
    employee: Employee,
    now_utc: Optional[datetime] = None,
) -> BreakRecord:
    _ensure_employee_active(employee)
    now = now_utc or datetime.now(timezone.utc)
    open_break = (
        db.execute(
            select(BreakRecord).where(
                BreakRecord.organization_id == organization_id,
                BreakRecord.employee_id == employee.id,
                BreakRecord.is_open.is_(True),
            )
        )
        .scalars()
        .first()
    )
    if not open_break:
        raise ConflictError("No active break found to end")

    open_break.break_end_at = now
    open_break.duration_minutes = max(
        0, int((now - _as_utc(open_break.break_start_at)).total_seconds() // 60)
    )
    open_break.is_open = False

    db.add(
        AttendanceEvent(
            organization_id=organization_id,
            session_id=open_break.session_id,
            employee_id=employee.id,
            event_type="break_end",
            event_timestamp=now,
            source="web_employee",
            metadata_json={"duration_minutes": open_break.duration_minutes},
        )
    )
    db.commit()
    db.refresh(open_break)
    return open_break


def perform_portal_attendance(
    db: Session,
    *,
    action: str,
    payload: PortalAttendanceRequest,
    terminal: AttendanceTerminal,
    now_utc: Optional[datetime] = None,
) -> TerminalPunchResponse:
    now = now_utc or datetime.now(timezone.utc)
    org = _resolve_terminal_organization(
        db, terminal=terminal, requested_slug=payload.organization_slug
    )

    employee = _verify_employee_secret(
        db,
        organization_id=org.id,
        employee_code=payload.employee_code,
        secret=payload.password,
        mode="password",
    )

    tz = _org_zone(org.timezone)
    if action == "check_in":
        shift = db.get(Shift, payload.shift_id)
        if not shift or shift.organization_id != org.id:
            raise NotFoundError("Selected shift not found for this organization.")
        target_date = _effective_shift_work_date(shift, tz, now)
        _ensure_employee_assigned_to_shift(
            db,
            organization_id=org.id,
            employee=employee,
            shift_id=shift.id,
            target_date=target_date,
        )
        return perform_check_in(
            db,
            organization_id=org.id,
            employee_code=employee.employee_code,
            verified_employee=employee,
            selected_shift=shift,
            terminal=terminal,
            location_id=terminal.location_id,
            source="portal_password",
            now_utc=now,
        )

    if action == "check_out":
        open_session = (
            db.execute(
                select(AttendanceSession)
                .where(
                    AttendanceSession.organization_id == org.id,
                    AttendanceSession.employee_id == employee.id,
                    AttendanceSession.is_open.is_(True),
                )
                .order_by(AttendanceSession.check_in_at.desc())
            )
            .scalars()
            .first()
        )
        shift = db.get(Shift, payload.shift_id)
        if not shift or shift.organization_id != org.id:
            raise NotFoundError("Selected shift not found for this organization.")
        target_date = (
            open_session.work_date
            if open_session
            else _effective_shift_work_date(shift, tz, now)
        )
        _ensure_employee_assigned_to_shift(
            db,
            organization_id=org.id,
            employee=employee,
            shift_id=shift.id,
            target_date=target_date,
        )
        return perform_check_out(
            db,
            organization_id=org.id,
            employee_code=employee.employee_code,
            verified_employee=employee,
            expected_shift_id=shift.id,
            terminal=terminal,
            source="portal_password",
            now_utc=now,
        )

    raise AppException(f"Unsupported attendance action: {action}")
