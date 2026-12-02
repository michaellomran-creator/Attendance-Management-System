from datetime import date, datetime, timezone
import re
from typing import Optional
import uuid

from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import Session

from app.core.exceptions import ConflictError
from app.core.security import hash_secret
from app.models.attendance import AttendanceSession
from app.models.employee import Employee
from app.models.organization import Organization, OrganizationSettings
from app.models.platform import PlatformSettings
from app.models.requests import LeaveType
from app.models.user import User, UserRole
from app.schemas.platform import (
    OrganizationOnboardRequest,
    OrganizationOut,
    PlatformAnalyticsOut,
)
from app.services.attendance_service import _org_zone
from app.services.audit_service import record_audit_log
from app.services.rbac_service import initialize_organization_roles


def _slugify(name: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")
    return slug or f"org-{uuid.uuid4().hex[:8]}"


def onboard_organization(
    db: Session,
    payload: OrganizationOnboardRequest,
    *,
    actor_user_id: uuid.UUID,
    actor_email: str,
    ip_address: Optional[str] = None,
) -> OrganizationOut:
    existing_user = (
        db.execute(
            select(User).where(User.email == payload.admin_email.lower().strip())
        )
        .scalars()
        .first()
    )
    if existing_user:
        raise ConflictError("An account with this administrator email already exists")

    base_slug = _slugify(payload.name)
    slug = base_slug
    counter = 1
    while (
        db.execute(select(Organization).where(Organization.slug == slug))
        .scalars()
        .first()
        is not None
    ):
        counter += 1
        slug = f"{base_slug}-{counter}"

    org = Organization(
        name=payload.name.strip(),
        slug=slug,
        organization_type=payload.organization_type.strip(),
        contact_person=payload.contact_person.strip(),
        business_email=payload.business_email.lower().strip(),
        phone_number=payload.phone_number.strip(),
        country=payload.country.strip(),
        timezone=payload.timezone.strip(),
        address=payload.address,
        estimated_employees=payload.estimated_employees,
        status="active",
    )
    db.add(org)
    db.flush()

    org_settings = OrganizationSettings(organization_id=org.id)
    db.add(org_settings)

    roles = initialize_organization_roles(db, org.id)

    admin_user = User(
        organization_id=org.id,
        email=payload.admin_email.lower().strip(),
        full_name=payload.admin_full_name.strip(),
        password_hash=hash_secret(payload.admin_password),
        is_platform_admin=False,
        is_active=True,
    )
    db.add(admin_user)
    db.flush()
    db.add(UserRole(user_id=admin_user.id, role_id=roles["org_admin"].id))

    # Seed default leave types for the new organization
    default_leave_types = [
        ("Annual Leave", "ANNUAL", True, 20),
        ("Sick Leave", "SICK", True, 12),
        ("Personal Leave", "PERSONAL", False, 5),
        ("Unpaid Leave", "UNPAID", False, None),
    ]
    for lt_name, lt_code, is_paid, max_days in default_leave_types:
        db.add(
            LeaveType(
                organization_id=org.id,
                name=lt_name,
                code=lt_code,
                is_paid=is_paid,
                max_days_per_year=max_days,
            )
        )

    record_audit_log(
        db,
        action="platform.organization_onboarded",
        entity_type="organization",
        entity_id=str(org.id),
        organization_id=org.id,
        actor_user_id=actor_user_id,
        actor_email=actor_email,
        ip_address=ip_address,
        metadata={
            "organization_name": org.name,
            "admin_email": admin_user.email,
        },
    )
    db.commit()
    db.refresh(org)

    return OrganizationOut(
        id=org.id,
        name=org.name,
        slug=org.slug,
        organization_type=org.organization_type,
        contact_person=org.contact_person,
        business_email=org.business_email,
        phone_number=org.phone_number,
        country=org.country,
        timezone=org.timezone,
        address=org.address,
        estimated_employees=org.estimated_employees,
        status=org.status,
        created_at=org.created_at,
        active_employees_count=0,
    )


def get_platform_analytics(
    db: Session, *, now_utc: Optional[datetime] = None
) -> PlatformAnalyticsOut:
    """Aggregate platform counts and per-organization local daily attendance."""
    current_utc = now_utc or datetime.now(timezone.utc)
    if current_utc.tzinfo is None:
        current_utc = current_utc.replace(tzinfo=timezone.utc)

    orgs = db.execute(
        select(
            Organization.id,
            Organization.organization_type,
            Organization.status,
            Organization.timezone,
        )
    ).all()

    total_orgs = len(orgs)
    active_orgs = 0
    suspended_orgs = 0
    organizations_by_type: dict[str, int] = {}
    org_ids_by_local_date: dict[date, list[uuid.UUID]] = {}

    for org_id, org_type, org_status, org_tz in orgs:
        if org_status == "active":
            active_orgs += 1
        elif org_status == "suspended":
            suspended_orgs += 1
        organizations_by_type[org_type] = organizations_by_type.get(org_type, 0) + 1

        tz = _org_zone(org_tz or "Africa/Addis_Ababa")
        local_today = current_utc.astimezone(tz).date()
        org_ids_by_local_date.setdefault(local_today, []).append(org_id)

    total_active_employees = db.execute(
        select(func.count(Employee.id)).where(Employee.employment_status == "active")
    ).scalar_one()

    if org_ids_by_local_date:
        date_filters = [
            and_(
                AttendanceSession.organization_id.in_(org_ids),
                AttendanceSession.work_date == local_date,
            )
            for local_date, org_ids in org_ids_by_local_date.items()
        ]
        sessions_today = db.execute(
            select(func.count(AttendanceSession.id)).where(or_(*date_filters))
        ).scalar_one()
    else:
        sessions_today = 0

    return PlatformAnalyticsOut(
        total_organizations=total_orgs,
        active_organizations=active_orgs,
        suspended_organizations=suspended_orgs,
        total_active_employees=total_active_employees,
        total_attendance_sessions_today=sessions_today,
        organizations_by_type=organizations_by_type,
    )


def get_or_create_platform_settings(db: Session) -> PlatformSettings:
    ps = db.execute(select(PlatformSettings)).scalars().first()
    if not ps:
        ps = PlatformSettings()
        db.add(ps)
        db.commit()
        db.refresh(ps)
    return ps
