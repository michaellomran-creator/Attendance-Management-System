from datetime import datetime, timezone
from typing import List, Optional
import uuid

from fastapi import APIRouter, Depends, Query, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.dependencies import (
    AuthContext,
    require_org_member,
    require_permissions,
)
from app.core.exceptions import (
    ConflictError,
    ForbiddenError,
    NotFoundError,
    ValidationError,
)
from app.models.attendance import AttendanceEvent, AttendanceSession
from app.models.employee import Employee
from app.models.requests import AttendanceCorrectionRequest, Notification
from app.schemas.requests import (
    CorrectionRequestCreate,
    CorrectionRequestOut,
    CorrectionRequestReview,
)
from app.services.attendance_service import (
    _as_utc,
    _upsert_daily_summary,
    recalculate_attendance_session,
    resolve_employee_shift,
    validate_session_breaks_within_window,
)
from app.services.audit_service import record_audit_log

router = APIRouter(prefix="/corrections", tags=["Attendance Corrections"])


@router.get("", response_model=List[CorrectionRequestOut])
def list_correction_requests(
    status_filter: Optional[str] = Query(default=None, alias="status"),
    auth: AuthContext = Depends(
        require_permissions(
            "attendance:correct_approve",
            "attendance:correct_request",
            "attendance:view_all",
            "attendance:view_department",
        )
    ),
    db: Session = Depends(get_db),
) -> List[CorrectionRequestOut]:
    query = select(AttendanceCorrectionRequest).where(
        AttendanceCorrectionRequest.organization_id == auth.organization_id
    )
    if (
        "attendance:view_all" not in auth.permissions
        and "attendance:view_department" not in auth.permissions
    ):
        emp = (
            db.execute(select(Employee).where(Employee.user_id == auth.user.id))
            .scalars()
            .first()
        )
        if not emp:
            return []
        query = query.where(AttendanceCorrectionRequest.employee_id == emp.id)
    elif "attendance:view_all" not in auth.permissions:
        if not auth.assigned_department_ids:
            return []
        dept_emp_ids = [
            row[0]
            for row in db.execute(
                select(Employee.id).where(
                    Employee.organization_id == auth.organization_id,
                    Employee.department_id.in_(auth.assigned_department_ids),
                )
            ).all()
        ]
        if not dept_emp_ids:
            return []
        query = query.where(AttendanceCorrectionRequest.employee_id.in_(dept_emp_ids))

    if status_filter:
        query = query.where(AttendanceCorrectionRequest.status == status_filter)

    rows = (
        db.execute(query.order_by(AttendanceCorrectionRequest.created_at.desc()))
        .scalars()
        .all()
    )
    if not rows:
        return []
    emp_ids = {r.employee_id for r in rows}
    employees = {
        e.id: e
        for e in db.execute(
            select(Employee).where(
                Employee.organization_id == auth.organization_id,
                Employee.id.in_(emp_ids),
            )
        )
        .scalars()
        .all()
    }
    return [
        CorrectionRequestOut(
            id=r.id,
            organization_id=r.organization_id,
            employee_id=r.employee_id,
            employee_name=f"{employees[r.employee_id].first_name} {employees[r.employee_id].last_name}"
            if r.employee_id in employees
            else "Unknown",
            employee_code=employees[r.employee_id].employee_code
            if r.employee_id in employees
            else "UNKNOWN",
            session_id=r.session_id,
            target_date=r.target_date,
            correction_type=r.correction_type,
            requested_check_in_at=r.requested_check_in_at,
            requested_check_out_at=r.requested_check_out_at,
            original_snapshot=r.original_snapshot,
            reason=r.reason,
            status=r.status,
            reviewed_at=r.reviewed_at,
            reviewer_comment=r.reviewer_comment,
            created_at=r.created_at,
        )
        for r in rows
    ]


@router.post(
    "",
    response_model=CorrectionRequestOut,
    status_code=status.HTTP_201_CREATED,
)
def submit_correction_request(
    payload: CorrectionRequestCreate,
    auth: AuthContext = Depends(require_permissions("attendance:correct_request")),
    db: Session = Depends(get_db),
) -> CorrectionRequestOut:
    emp = (
        db.execute(
            select(Employee).where(
                Employee.organization_id == auth.organization_id,
                Employee.user_id == auth.user.id,
            )
        )
        .scalars()
        .first()
    )
    if not emp:
        raise NotFoundError("No employee profile linked to your user account")
    if emp.employment_status != "active":
        raise ForbiddenError(
            f"Employee status is '{emp.employment_status}' and cannot submit correction requests"
        )

    if payload.correction_type == "missed_check_in" and payload.requested_check_in_at is None:
        raise ValidationError(
            "requested_check_in_at is required for missed_check_in corrections"
        )
    if payload.correction_type == "missed_check_out" and payload.requested_check_out_at is None:
        raise ValidationError(
            "requested_check_out_at is required for missed_check_out corrections"
        )
    if (
        payload.correction_type == "time_adjustment"
        and payload.requested_check_in_at is None
        and payload.requested_check_out_at is None
    ):
        raise ValidationError(
            "At least one of requested_check_in_at or requested_check_out_at is required"
        )
    if payload.session_id is None and payload.requested_check_in_at is None:
        raise ValidationError(
            "requested_check_in_at is required when session_id is not provided"
        )

    snapshot = {}
    if payload.session_id:
        session = db.get(AttendanceSession, payload.session_id)
        if not session or session.organization_id != auth.organization_id:
            raise NotFoundError("Attendance session not found")
        if session.employee_id != emp.id:
            raise ForbiddenError("Cannot request correction for another employee's session")
        effective_in = (
            _as_utc(payload.requested_check_in_at)
            if payload.requested_check_in_at is not None
            else _as_utc(session.check_in_at)
        )
        effective_out = (
            _as_utc(payload.requested_check_out_at)
            if payload.requested_check_out_at is not None
            else (_as_utc(session.check_out_at) if session.check_out_at is not None else None)
        )
        if effective_out is not None and effective_out < effective_in:
            raise ValidationError("Check-out time cannot be earlier than check-in time")
        validate_session_breaks_within_window(
            db,
            session_id=session.id,
            check_in_utc=effective_in,
            check_out_utc=effective_out,
        )
        snapshot = {
            "check_in_at": _as_utc(session.check_in_at).isoformat(),
            "check_out_at": _as_utc(session.check_out_at).isoformat()
            if session.check_out_at
            else None,
            "status": session.status,
        }

    req = AttendanceCorrectionRequest(
        organization_id=auth.organization_id,
        employee_id=emp.id,
        session_id=payload.session_id,
        target_date=payload.target_date,
        correction_type=payload.correction_type,
        requested_check_in_at=payload.requested_check_in_at,
        requested_check_out_at=payload.requested_check_out_at,
        original_snapshot=snapshot,
        reason=payload.reason.strip(),
        status="pending",
    )
    db.add(req)
    db.commit()
    db.refresh(req)

    return CorrectionRequestOut(
        id=req.id,
        organization_id=req.organization_id,
        employee_id=req.employee_id,
        employee_name=f"{emp.first_name} {emp.last_name}",
        employee_code=emp.employee_code,
        session_id=req.session_id,
        target_date=req.target_date,
        correction_type=req.correction_type,
        requested_check_in_at=req.requested_check_in_at,
        requested_check_out_at=req.requested_check_out_at,
        original_snapshot=req.original_snapshot,
        reason=req.reason,
        status=req.status,
        reviewed_at=req.reviewed_at,
        reviewer_comment=req.reviewer_comment,
        created_at=req.created_at,
    )


@router.patch("/{request_id}/review", response_model=CorrectionRequestOut)
def review_correction_request(
    request_id: uuid.UUID,
    payload: CorrectionRequestReview,
    auth: AuthContext = Depends(require_permissions("attendance:correct_approve")),
    db: Session = Depends(get_db),
) -> CorrectionRequestOut:
    req = db.get(AttendanceCorrectionRequest, request_id)
    if not req or req.organization_id != auth.organization_id:
        raise NotFoundError("Correction request not found")
    if req.status != "pending":
        raise ConflictError("Correction request has already been reviewed")

    emp = db.get(Employee, req.employee_id)
    if emp and emp.user_id == auth.user.id:
        raise ForbiddenError("You cannot approve or reject your own correction request")
    if "attendance:view_all" not in auth.permissions:
        if not emp or not emp.department_id or emp.department_id not in auth.assigned_department_ids:
            raise ForbiddenError("Not authorized to review corrections for this department")

    if not emp:
        raise NotFoundError("Employee not found for correction request")

    # Validate approval prerequisites BEFORE mutating req or any attendance session
    target_session: Optional[AttendanceSession] = None
    resolved_check_in: Optional[datetime] = None
    resolved_check_out: Optional[datetime] = None

    if payload.status == "approved":
        if req.session_id:
            target_session = db.get(AttendanceSession, req.session_id)
            if not target_session or target_session.organization_id != auth.organization_id:
                raise NotFoundError("Referenced attendance session not found")
            if target_session.employee_id != req.employee_id:
                raise ValidationError(
                    "Referenced attendance session does not belong to this employee"
                )
            if req.requested_check_in_at is None and req.requested_check_out_at is None:
                raise ValidationError(
                    "Correction request does not specify check-in or check-out timestamps"
                )
            resolved_check_in = (
                _as_utc(req.requested_check_in_at)
                if req.requested_check_in_at is not None
                else _as_utc(target_session.check_in_at)
            )
            resolved_check_out = (
                _as_utc(req.requested_check_out_at)
                if req.requested_check_out_at is not None
                else (
                    _as_utc(target_session.check_out_at)
                    if target_session.check_out_at is not None
                    else None
                )
            )
            if resolved_check_out is not None and resolved_check_out < resolved_check_in:
                raise ValidationError(
                    "Check-out time cannot be earlier than check-in time"
                )
            validate_session_breaks_within_window(
                db,
                session_id=target_session.id,
                check_in_utc=resolved_check_in,
                check_out_utc=resolved_check_out,
            )
        else:
            if req.requested_check_in_at is None:
                raise ValidationError(
                    "Correction request without a session must include requested_check_in_at"
                )
            resolved_check_in = _as_utc(req.requested_check_in_at)
            resolved_check_out = (
                _as_utc(req.requested_check_out_at)
                if req.requested_check_out_at is not None
                else None
            )
            if resolved_check_out is not None and resolved_check_out < resolved_check_in:
                raise ValidationError(
                    "Check-out time cannot be earlier than check-in time"
                )
            if resolved_check_out is None:
                existing_open = (
                    db.execute(
                        select(AttendanceSession).where(
                            AttendanceSession.organization_id == auth.organization_id,
                            AttendanceSession.employee_id == req.employee_id,
                            AttendanceSession.is_open.is_(True),
                        )
                    )
                    .scalars()
                    .first()
                )
                if existing_open:
                    raise ConflictError(
                        "Employee already has an open check-in session; cannot create another without a check-out time"
                    )

    now = datetime.now(timezone.utc)
    req.status = payload.status
    req.reviewed_by_user_id = auth.user.id
    req.reviewed_at = now
    req.reviewer_comment = payload.reviewer_comment

    if payload.status == "approved":
        assert resolved_check_in is not None
        if target_session is not None:
            recalculate_attendance_session(
                db,
                session=target_session,
                check_in_utc=resolved_check_in,
                check_out_utc=resolved_check_out,
            )
            db.add(
                AttendanceEvent(
                    organization_id=auth.organization_id,
                    session_id=target_session.id,
                    employee_id=req.employee_id,
                    location_id=target_session.location_id,
                    event_type="correction",
                    event_timestamp=now,
                    source="admin_correction",
                    metadata_json={
                        "correction_request_id": str(req.id),
                        "original_snapshot": req.original_snapshot,
                        "reason": req.reason,
                        "reviewer_comment": payload.reviewer_comment,
                    },
                )
            )
        else:
            shift = resolve_employee_shift(
                db,
                organization_id=auth.organization_id,
                employee=emp,
                target_date=req.target_date,
            )
            target_session = AttendanceSession(
                organization_id=auth.organization_id,
                employee_id=req.employee_id,
                shift_id=shift.id if shift else None,
                location_id=emp.location_id,
                work_date=req.target_date,
                check_in_at=resolved_check_in,
                check_out_at=resolved_check_out,
                status="incomplete",
                is_open=resolved_check_out is None,
                notes=f"Created via approved correction {req.id}",
            )
            db.add(target_session)
            db.flush()
            recalculate_attendance_session(
                db,
                session=target_session,
                check_in_utc=resolved_check_in,
                check_out_utc=resolved_check_out,
            )
            if resolved_check_out is None:
                target_session.status = "incomplete"
            db.add(
                AttendanceEvent(
                    organization_id=auth.organization_id,
                    session_id=target_session.id,
                    employee_id=req.employee_id,
                    location_id=target_session.location_id,
                    event_type="correction",
                    event_timestamp=now,
                    source="admin_correction",
                    metadata_json={
                        "correction_request_id": str(req.id),
                        "reason": req.reason,
                    },
                )
            )

        _upsert_daily_summary(
            db,
            organization_id=auth.organization_id,
            employee_id=req.employee_id,
            summary_date=target_session.work_date,
        )

    if emp and emp.user_id:
        db.add(
            Notification(
                organization_id=auth.organization_id,
                user_id=emp.user_id,
                title=f"Correction request {payload.status}",
                message=f"Your attendance correction for {req.target_date} was {payload.status}.",
                category="correction",
            )
        )

    record_audit_log(
        db,
        action=f"attendance_correction.{payload.status}",
        entity_type="attendance_correction_request",
        entity_id=str(req.id),
        organization_id=auth.organization_id,
        actor_user_id=auth.user.id,
        actor_email=auth.user.email,
        reason=payload.reviewer_comment,
        metadata={"original_snapshot": req.original_snapshot},
    )
    db.commit()
    db.refresh(req)

    return CorrectionRequestOut(
        id=req.id,
        organization_id=req.organization_id,
        employee_id=req.employee_id,
        employee_name=f"{emp.first_name} {emp.last_name}" if emp else "Unknown",
        employee_code=emp.employee_code if emp else "UNKNOWN",
        session_id=req.session_id,
        target_date=req.target_date,
        correction_type=req.correction_type,
        requested_check_in_at=req.requested_check_in_at,
        requested_check_out_at=req.requested_check_out_at,
        original_snapshot=req.original_snapshot,
        reason=req.reason,
        status=req.status,
        reviewed_at=req.reviewed_at,
        reviewer_comment=req.reviewer_comment,
        created_at=req.created_at,
    )
