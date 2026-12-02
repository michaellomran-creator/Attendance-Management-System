from datetime import date
from typing import Optional
import uuid

from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.dependencies import AuthContext, require_permissions
from app.services.attendance_service import organization_local_today
from app.services.report_service import (
    export_rows_to_csv,
    export_rows_to_excel,
    generate_daily_report,
    generate_monthly_report,
)

router = APIRouter(prefix="/reports", tags=["Reports & Exports"])


def _allowed_depts(auth: AuthContext) -> Optional[set[uuid.UUID]]:
    if "attendance:view_all" not in auth.permissions:
        return auth.assigned_department_ids
    return None


def _resolve_daily_date(
    db: Session, organization_id: uuid.UUID, report_date: Optional[date]
) -> date:
    if report_date is not None:
        return report_date
    local_today, _ = organization_local_today(db, organization_id)
    return local_today


def _resolve_year_month(
    db: Session,
    organization_id: uuid.UUID,
    year: Optional[int],
    month: Optional[int],
) -> tuple[int, int]:
    if year is not None and month is not None:
        return year, month
    local_today, _ = organization_local_today(db, organization_id)
    return (
        year if year is not None else local_today.year,
        month if month is not None else local_today.month,
    )


@router.get("/daily")
def daily_report(
    report_date: Optional[date] = Query(default=None),
    department_id: Optional[uuid.UUID] = Query(default=None),
    location_id: Optional[uuid.UUID] = Query(default=None),
    auth: AuthContext = Depends(require_permissions("report:view")),
    db: Session = Depends(get_db),
) -> list[dict]:
    effective_date = _resolve_daily_date(db, auth.organization_id, report_date)
    return generate_daily_report(
        db,
        organization_id=auth.organization_id,
        report_date=effective_date,
        department_id=department_id,
        location_id=location_id,
        allowed_department_ids=_allowed_depts(auth),
    )


@router.get("/monthly")
def monthly_report(
    year: Optional[int] = Query(default=None, ge=1970, le=2100),
    month: Optional[int] = Query(default=None, ge=1, le=12),
    department_id: Optional[uuid.UUID] = Query(default=None),
    auth: AuthContext = Depends(require_permissions("report:view")),
    db: Session = Depends(get_db),
) -> list[dict]:
    effective_year, effective_month = _resolve_year_month(
        db, auth.organization_id, year, month
    )
    return generate_monthly_report(
        db,
        organization_id=auth.organization_id,
        year=effective_year,
        month=effective_month,
        department_id=department_id,
        allowed_department_ids=_allowed_depts(auth),
    )


@router.get("/daily/export")
def export_daily_report(
    report_date: Optional[date] = Query(default=None),
    format: str = Query(default="csv", pattern="^(csv|xlsx)$"),
    department_id: Optional[uuid.UUID] = Query(default=None),
    auth: AuthContext = Depends(require_permissions("report:export")),
    db: Session = Depends(get_db),
) -> Response:
    effective_date = _resolve_daily_date(db, auth.organization_id, report_date)
    rows = generate_daily_report(
        db,
        organization_id=auth.organization_id,
        report_date=effective_date,
        department_id=department_id,
        allowed_department_ids=_allowed_depts(auth),
    )
    if format == "xlsx":
        content = export_rows_to_excel(rows, f"Daily {effective_date.isoformat()}")
        return Response(
            content=content,
            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers={
                "Content-Disposition": f"attachment; filename=daily_attendance_{effective_date.isoformat()}.xlsx"
            },
        )
    content = export_rows_to_csv(rows)
    return Response(
        content=content,
        media_type="text/csv",
        headers={
            "Content-Disposition": f"attachment; filename=daily_attendance_{effective_date.isoformat()}.csv"
        },
    )


@router.get("/monthly/export")
def export_monthly_report(
    year: Optional[int] = Query(default=None, ge=1970, le=2100),
    month: Optional[int] = Query(default=None, ge=1, le=12),
    format: str = Query(default="csv", pattern="^(csv|xlsx)$"),
    department_id: Optional[uuid.UUID] = Query(default=None),
    auth: AuthContext = Depends(require_permissions("report:export")),
    db: Session = Depends(get_db),
) -> Response:
    effective_year, effective_month = _resolve_year_month(
        db, auth.organization_id, year, month
    )
    rows = generate_monthly_report(
        db,
        organization_id=auth.organization_id,
        year=effective_year,
        month=effective_month,
        department_id=department_id,
        allowed_department_ids=_allowed_depts(auth),
    )
    if format == "xlsx":
        content = export_rows_to_excel(
            rows, f"Monthly {effective_year}-{effective_month:02d}"
        )
        return Response(
            content=content,
            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers={
                "Content-Disposition": f"attachment; filename=monthly_attendance_{effective_year}_{effective_month:02d}.xlsx"
            },
        )
    content = export_rows_to_csv(rows)
    return Response(
        content=content,
        media_type="text/csv",
        headers={
            "Content-Disposition": f"attachment; filename=monthly_attendance_{effective_year}_{effective_month:02d}.csv"
        },
    )
