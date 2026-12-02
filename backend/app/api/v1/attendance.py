from datetime import date, datetime, timedelta, timezone
from typing import List, Optional
import uuid

from fastapi import APIRouter, Depends, Query
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.dependencies import (
    AuthContext,
    get_authenticated_terminal,
    require_permissions,
)
from app.core.exceptions import ForbiddenError
from app.models.attendance import AttendanceSession, AttendanceTerminal, BreakRecord
from app.models.employee import Employee
from app.models.organization import Department, Location, Organization
from app.models.requests import LeaveRequest
from app.models.shift import Shift
from app.schemas.attendance import (
    AttendanceSessionOut,
    DashboardMetricsOut,
    ManagerAssignShiftRequest,
    ManagerResolveOpenSessionRequest,
    PortalAttendanceRequest,
    PortalContextOut,
    TerminalPunchResponse,
)
from app.services.attendance_service import (
    assign_shift_to_unlinked_session_by_manager,
    get_portal_context,
    organization_local_today,
    perform_portal_attendance,
    resolve_open_session_by_manager,
)

router = APIRouter(prefix="/attendance", tags=["Attendance"])


def _serialize_session(
    s: AttendanceSession,
    employees: dict[uuid.UUID, Employee],
    departments: dict[uuid.UUID, str],
    shifts: dict[uuid.UUID, str],
    locations: dict[uuid.UUID, str],
    org_local_today: date,
) -> AttendanceSessionOut:
    emp = employees.get(s.employee_id)
    return AttendanceSessionOut(
        id=s.id,
        organization_id=s.organization_id,
        employee_id=s.employee_id,
        employee_code=emp.employee_code if emp else "UNKNOWN",
        employee_name=f"{emp.first_name} {emp.last_name}" if emp else "Unknown",
        department_name=departments.get(emp.department_id) if emp and emp.department_id else None,
        shift_id=s.shift_id,
        shift_name=shifts.get(s.shift_id) if s.shift_id else None,
        location_name=locations.get(s.location_id) if s.location_id else None,
        work_date=s.work_date,
        check_in_at=s.check_in_at,
        check_out_at=s.check_out_at,
        status=s.status,
        is_open=s.is_open,
        is_unlinked=s.shift_id is None,
        is_stale_open=bool(s.is_open and s.work_date < org_local_today),
        is_late=s.is_late,
        late_minutes=s.late_minutes,
        is_early_departure=s.is_early_departure,
        early_departure_minutes=s.early_departure_minutes,
        gross_minutes=s.gross_minutes,
        break_minutes=s.break_minutes,
        net_minutes=s.net_minutes,
        overtime_minutes=s.overtime_minutes,
        overtime_approved=s.overtime_approved,
    )


def _serialize_sessions_batch(
    db: Session,
    *,
    organization_id: uuid.UUID,
    rows: List[AttendanceSession],
) -> List[AttendanceSessionOut]:
    if not rows:
        return []
    org_local_today, _ = organization_local_today(db, organization_id)
    emp_ids = {s.employee_id for s in rows}
    shift_ids = {s.shift_id for s in rows if s.shift_id is not None}
    loc_ids = {s.location_id for s in rows if s.location_id is not None}

    employees = (
        {
            e.id: e
            for e in db.execute(
                select(Employee).where(
                    Employee.organization_id == organization_id,
                    Employee.id.in_(emp_ids),
                )
            )
            .scalars()
            .all()
        }
        if emp_ids
        else {}
    )
    dept_ids = {
        e.department_id for e in employees.values() if e.department_id is not None
    }
    departments = (
        {
            d.id: d.name
            for d in db.execute(
                select(Department).where(
                    Department.organization_id == organization_id,
                    Department.id.in_(dept_ids),
                )
            )
            .scalars()
            .all()
        }
        if dept_ids
        else {}
    )
    shifts = (
        {
            s.id: s.name
            for s in db.execute(
                select(Shift).where(
                    Shift.organization_id == organization_id,
                    Shift.id.in_(shift_ids),
                )
            )
            .scalars()
            .all()
        }
        if shift_ids
        else {}
    )
    locations = (
        {
            l.id: l.name
            for l in db.execute(
                select(Location).where(
                    Location.organization_id == organization_id,
                    Location.id.in_(loc_ids),
                )
            )
            .scalars()
            .all()
        }
        if loc_ids
        else {}
    )
    return [
        _serialize_session(s, employees, departments, shifts, locations, org_local_today)
        for s in rows
    ]


@router.get("/dashboard", response_model=DashboardMetricsOut)
def get_dashboard_metrics(
    auth: AuthContext = Depends(
        require_permissions("attendance:view_all", "attendance:view_department")
    ),
    db: Session = Depends(get_db),
) -> DashboardMetricsOut:
    today, _ = organization_local_today(db, auth.organization_id)

    emp_query = select(Employee).where(
        Employee.organization_id == auth.organization_id,
        Employee.employment_status == "active",
    )
    scoped_depts = None
    if (
        "attendance:view_all" not in auth.permissions
        and "attendance:view_department" in auth.permissions
    ):
        scoped_depts = auth.assigned_department_ids
        if not scoped_depts:
            return DashboardMetricsOut(
                total_active_employees=0,
                present_today=0,
                absent_today=0,
                late_today=0,
                currently_working=0,
                currently_on_break=0,
                incomplete_attendance=0,
                approved_leave_today=0,
                daily_trend=[],
                department_comparison=[],
            )
        emp_query = emp_query.where(Employee.department_id.in_(scoped_depts))

    active_employees = db.execute(emp_query).scalars().all()
    emp_ids = {e.id for e in active_employees}
    total_active = len(active_employees)

    trend_start = today - timedelta(days=6)
    trend_sessions = (
        db.execute(
            select(AttendanceSession).where(
                AttendanceSession.organization_id == auth.organization_id,
                AttendanceSession.work_date >= trend_start,
                AttendanceSession.work_date <= today,
            )
        )
        .scalars()
        .all()
    )
    if scoped_depts is not None:
        trend_sessions = [s for s in trend_sessions if s.employee_id in emp_ids]

    sessions_today = [s for s in trend_sessions if s.work_date == today]

    present_emp_ids = {s.employee_id for s in sessions_today}
    late_emp_ids = {s.employee_id for s in sessions_today if s.is_late}
    currently_working = len([s for s in sessions_today if s.is_open])
    incomplete_count = len(
        [s for s in sessions_today if s.status == "incomplete"]
    )

    stale_open_query = select(func.count(AttendanceSession.id)).where(
        AttendanceSession.organization_id == auth.organization_id,
        AttendanceSession.is_open.is_(True),
        AttendanceSession.work_date < today,
    )
    if scoped_depts is not None:
        stale_open_sessions = (
            db.execute(
                stale_open_query.where(AttendanceSession.employee_id.in_(emp_ids))
            ).scalar_one()
            if emp_ids
            else 0
        )
    else:
        stale_open_sessions = db.execute(stale_open_query).scalar_one()

    open_breaks_query = select(func.count(BreakRecord.id)).where(
        BreakRecord.organization_id == auth.organization_id,
        BreakRecord.is_open.is_(True),
    )
    if scoped_depts is not None:
        if not emp_ids:
            open_breaks_count = 0
        else:
            open_breaks_count = db.execute(
                open_breaks_query.where(BreakRecord.employee_id.in_(emp_ids))
            ).scalar_one()
    else:
        open_breaks_count = db.execute(open_breaks_query).scalar_one()

    approved_leaves = (
        db.execute(
            select(LeaveRequest).where(
                LeaveRequest.organization_id == auth.organization_id,
                LeaveRequest.status == "approved",
                LeaveRequest.start_date <= today,
                LeaveRequest.end_date >= today,
            )
        )
        .scalars()
        .all()
    )
    leave_emp_ids = {
        lv.employee_id
        for lv in approved_leaves
        if scoped_depts is None or lv.employee_id in emp_ids
    }

    absent_today = max(
        0, total_active - len(present_emp_ids | leave_emp_ids)
    )

    daily_trend = []
    for offset in range(7):
        d = trend_start + timedelta(days=offset)
        day_sessions = [s for s in trend_sessions if s.work_date == d]
        present_cnt = len({s.employee_id for s in day_sessions})
        late_cnt = len({s.employee_id for s in day_sessions if s.is_late})
        daily_trend.append(
            {
                "date": d.isoformat(),
                "present": present_cnt,
                "late": late_cnt,
                "absent": max(0, total_active - present_cnt),
            }
        )

    # Department comparison
    depts = (
        db.execute(
            select(Department).where(Department.organization_id == auth.organization_id)
        )
        .scalars()
        .all()
    )
    department_comparison = []
    for dept in depts:
        if scoped_depts is not None and dept.id not in scoped_depts:
            continue
        dept_emps = {e.id for e in active_employees if e.department_id == dept.id}
        dept_present = len(dept_emps & present_emp_ids)
        dept_late = len(dept_emps & late_emp_ids)
        department_comparison.append(
            {
                "department": dept.name,
                "total": len(dept_emps),
                "present": dept_present,
                "late": dept_late,
            }
        )

    return DashboardMetricsOut(
        total_active_employees=total_active,
        present_today=len(present_emp_ids),
        absent_today=absent_today,
        late_today=len(late_emp_ids),
        currently_working=currently_working,
        stale_open_sessions=stale_open_sessions,
        currently_on_break=open_breaks_count,
        incomplete_attendance=incomplete_count,
        approved_leave_today=len(leave_emp_ids),
        daily_trend=daily_trend,
        department_comparison=department_comparison,
    )


@router.get("/sessions", response_model=List[AttendanceSessionOut])
def list_attendance_sessions(
    work_date: Optional[date] = Query(default=None),
    department_id: Optional[uuid.UUID] = Query(default=None),
    location_id: Optional[uuid.UUID] = Query(default=None),
    status_filter: Optional[str] = Query(default=None, alias="status"),
    is_open: Optional[bool] = Query(default=None),
    stale_only: Optional[bool] = Query(default=None),
    unlinked_only: Optional[bool] = Query(default=None),
    limit: int = Query(default=100, ge=1, le=500),
    auth: AuthContext = Depends(
        require_permissions(
            "attendance:view_all", "attendance:view_department", "attendance:view_own"
        )
    ),
    db: Session = Depends(get_db),
) -> List[AttendanceSessionOut]:
    query = select(AttendanceSession).where(
        AttendanceSession.organization_id == auth.organization_id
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
        query = query.where(AttendanceSession.employee_id == emp.id)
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
        query = query.where(AttendanceSession.employee_id.in_(dept_emp_ids))

    if work_date:
        query = query.where(AttendanceSession.work_date == work_date)
    if location_id:
        query = query.where(AttendanceSession.location_id == location_id)
    if status_filter:
        query = query.where(AttendanceSession.status == status_filter)
    if is_open is not None:
        query = query.where(AttendanceSession.is_open == is_open)
    if stale_only:
        local_today, _ = organization_local_today(db, auth.organization_id)
        query = query.where(
            AttendanceSession.is_open.is_(True),
            AttendanceSession.work_date < local_today,
        )
    if unlinked_only:
        query = query.where(AttendanceSession.shift_id.is_(None))
    if department_id:
        dept_emp_ids = [
            row[0]
            for row in db.execute(
                select(Employee.id).where(
                    Employee.organization_id == auth.organization_id,
                    Employee.department_id == department_id,
                )
            ).all()
        ]
        if not dept_emp_ids:
            return []
        query = query.where(AttendanceSession.employee_id.in_(dept_emp_ids))

    rows = (
        db.execute(
            query.order_by(AttendanceSession.check_in_at.desc()).limit(limit)
        )
        .scalars()
        .all()
    )
    return _serialize_sessions_batch(
        db, organization_id=auth.organization_id, rows=rows
    )


@router.post("/sessions/{session_id}/resolve", response_model=AttendanceSessionOut)
def resolve_open_attendance_session(
    session_id: uuid.UUID,
    payload: ManagerResolveOpenSessionRequest,
    auth: AuthContext = Depends(require_permissions("attendance:correct_approve")),
    db: Session = Depends(get_db),
) -> AttendanceSessionOut:
    allowed_depts = (
        None
        if "attendance:view_all" in auth.permissions
        else set(auth.assigned_department_ids or [])
    )
    resolved = resolve_open_session_by_manager(
        db,
        organization_id=auth.organization_id,
        session_id=session_id,
        actor_user_id=auth.user.id,
        actor_email=auth.user.email,
        check_out_utc=payload.check_out_at,
        reason=payload.reason,
        allowed_department_ids=allowed_depts,
    )
    return _serialize_sessions_batch(
        db, organization_id=auth.organization_id, rows=[resolved]
    )[0]


@router.post("/sessions/{session_id}/assign-shift", response_model=AttendanceSessionOut)
def assign_shift_to_attendance_session(
    session_id: uuid.UUID,
    payload: ManagerAssignShiftRequest,
    auth: AuthContext = Depends(require_permissions("attendance:correct_approve")),
    db: Session = Depends(get_db),
) -> AttendanceSessionOut:
    allowed_depts = (
        None
        if "attendance:view_all" in auth.permissions
        else set(auth.assigned_department_ids or [])
    )
    updated = assign_shift_to_unlinked_session_by_manager(
        db,
        organization_id=auth.organization_id,
        session_id=session_id,
        shift_id=payload.shift_id,
        actor_user_id=auth.user.id,
        actor_email=auth.user.email,
        reason=payload.reason,
        allowed_department_ids=allowed_depts,
    )
    return _serialize_sessions_batch(
        db, organization_id=auth.organization_id, rows=[updated]
    )[0]


@router.get("/portal/context", response_model=PortalContextOut)
def get_attendance_portal_context(
    org: Optional[str] = Query(default=None, min_length=2, max_length=120),
    terminal: AttendanceTerminal = Depends(get_authenticated_terminal),
    db: Session = Depends(get_db),
) -> PortalContextOut:
    return get_portal_context(db, terminal=terminal, requested_slug=org)


@router.post("/portal/check-in", response_model=TerminalPunchResponse)
def portal_check_in(
    payload: PortalAttendanceRequest,
    terminal: AttendanceTerminal = Depends(get_authenticated_terminal),
    db: Session = Depends(get_db),
) -> TerminalPunchResponse:
    return perform_portal_attendance(
        db, action="check_in", payload=payload, terminal=terminal
    )


@router.post("/portal/check-out", response_model=TerminalPunchResponse)
def portal_check_out(
    payload: PortalAttendanceRequest,
    terminal: AttendanceTerminal = Depends(get_authenticated_terminal),
    db: Session = Depends(get_db),
) -> TerminalPunchResponse:
    return perform_portal_attendance(
        db, action="check_out", payload=payload, terminal=terminal
    )
