from typing import List, Optional
import uuid

from fastapi import APIRouter, Depends, Query, Request, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.dependencies import (
    AuthContext,
    get_client_ip,
    require_platform_admin,
)
from app.core.exceptions import ConflictError, ForbiddenError, NotFoundError
from app.core.security import hash_secret
from app.models.employee import Employee
from app.models.organization import Organization
from app.models.platform import AuditLog
from app.models.user import User
from app.schemas.platform import (
    AuditLogOut,
    OrganizationOnboardRequest,
    OrganizationOut,
    OrganizationStatusUpdate,
    PlatformAnalyticsOut,
    PlatformOrganizationUpdate,
    PlatformSettingsOut,
    PlatformSettingsUpdate,
    PlatformUserCreate,
    PlatformUserOut,
    PlatformUserUpdate,
)
from app.services.audit_service import record_audit_log
from app.services.auth_service import (
    revoke_organization_refresh_tokens,
    revoke_user_refresh_tokens,
)
from app.services.platform_service import (
    get_or_create_platform_settings,
    get_platform_analytics,
    onboard_organization,
)

router = APIRouter(prefix="/platform", tags=["Platform Administration"])


def _serialize_org_out(
    db: Session,
    org: Organization,
    *,
    active_employees_count: Optional[int] = None,
) -> OrganizationOut:
    if active_employees_count is None:
        active_employees_count = db.execute(
            select(func.count(Employee.id)).where(
                Employee.organization_id == org.id,
                Employee.employment_status == "active",
            )
        ).scalar_one()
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
        active_employees_count=active_employees_count,
    )


@router.get("/analytics", response_model=PlatformAnalyticsOut)
def platform_analytics(
    _: AuthContext = Depends(require_platform_admin),
    db: Session = Depends(get_db),
) -> PlatformAnalyticsOut:
    return get_platform_analytics(db)


@router.get("/organizations", response_model=List[OrganizationOut])
def list_organizations(
    status_filter: Optional[str] = Query(default=None, alias="status"),
    search: Optional[str] = Query(default=None),
    _: AuthContext = Depends(require_platform_admin),
    db: Session = Depends(get_db),
) -> List[OrganizationOut]:
    query = select(Organization).order_by(Organization.created_at.desc())
    if status_filter:
        query = query.where(Organization.status == status_filter)
    if search:
        like = f"%{search.strip()}%"
        query = query.where(
            Organization.name.ilike(like)
            | Organization.business_email.ilike(like)
            | Organization.slug.ilike(like)
        )
    orgs = db.execute(query).scalars().all()
    if not orgs:
        return []

    org_ids = [org.id for org in orgs]
    counts_rows = db.execute(
        select(Employee.organization_id, func.count(Employee.id))
        .where(
            Employee.organization_id.in_(org_ids),
            Employee.employment_status == "active",
        )
        .group_by(Employee.organization_id)
    ).all()
    counts_by_org = {org_id: count for org_id, count in counts_rows}
    return [
        _serialize_org_out(
            db, org, active_employees_count=counts_by_org.get(org.id, 0)
        )
        for org in orgs
    ]


@router.get("/organizations/{organization_id}", response_model=OrganizationOut)
def get_organization_detail(
    organization_id: uuid.UUID,
    _: AuthContext = Depends(require_platform_admin),
    db: Session = Depends(get_db),
) -> OrganizationOut:
    org = db.get(Organization, organization_id)
    if not org:
        raise NotFoundError("Organization not found")
    return _serialize_org_out(db, org)


@router.patch("/organizations/{organization_id}", response_model=OrganizationOut)
def update_organization_detail(
    organization_id: uuid.UUID,
    payload: PlatformOrganizationUpdate,
    auth: AuthContext = Depends(require_platform_admin),
    db: Session = Depends(get_db),
) -> OrganizationOut:
    org = db.get(Organization, organization_id)
    if not org:
        raise NotFoundError("Organization not found")
    data = payload.model_dump(exclude_unset=True)
    for field, val in data.items():
        setattr(org, field, val.strip() if isinstance(val, str) else val)
    record_audit_log(
        db,
        action="platform.organization_updated",
        entity_type="organization",
        entity_id=str(org.id),
        organization_id=org.id,
        actor_user_id=auth.user.id,
        actor_email=auth.user.email,
        metadata={"updated_fields": list(data.keys())},
    )
    db.commit()
    db.refresh(org)
    return _serialize_org_out(db, org)


@router.post(
    "/organizations",
    response_model=OrganizationOut,
    status_code=status.HTTP_201_CREATED,
)
def onboard_org(
    payload: OrganizationOnboardRequest,
    request: Request,
    auth: AuthContext = Depends(require_platform_admin),
    db: Session = Depends(get_db),
) -> OrganizationOut:
    return onboard_organization(
        db,
        payload,
        actor_user_id=auth.user.id,
        actor_email=auth.user.email,
        ip_address=get_client_ip(request),
    )


@router.patch("/organizations/{organization_id}/status", response_model=OrganizationOut)
def update_organization_status(
    organization_id: uuid.UUID,
    payload: OrganizationStatusUpdate,
    auth: AuthContext = Depends(require_platform_admin),
    db: Session = Depends(get_db),
) -> OrganizationOut:
    org = db.get(Organization, organization_id)
    if not org:
        raise NotFoundError("Organization not found")

    previous = org.status
    org.status = payload.status
    if payload.status != "active":
        revoke_organization_refresh_tokens(db, org.id)
    record_audit_log(
        db,
        action="platform.organization_status_updated",
        entity_type="organization",
        entity_id=str(org.id),
        organization_id=org.id,
        actor_user_id=auth.user.id,
        actor_email=auth.user.email,
        reason=payload.reason,
        metadata={"previous_status": previous, "new_status": payload.status},
    )
    db.commit()
    db.refresh(org)
    return _serialize_org_out(db, org)


@router.get("/settings", response_model=PlatformSettingsOut)
def get_platform_settings(
    _: AuthContext = Depends(require_platform_admin),
    db: Session = Depends(get_db),
) -> PlatformSettingsOut:
    return PlatformSettingsOut.model_validate(get_or_create_platform_settings(db))


@router.patch("/settings", response_model=PlatformSettingsOut)
def update_platform_settings(
    payload: PlatformSettingsUpdate,
    auth: AuthContext = Depends(require_platform_admin),
    db: Session = Depends(get_db),
) -> PlatformSettingsOut:
    ps = get_or_create_platform_settings(db)
    for field, val in payload.model_dump(exclude_unset=True).items():
        setattr(ps, field, val)
    record_audit_log(
        db,
        action="platform.settings_updated",
        entity_type="platform_settings",
        entity_id=str(ps.id),
        actor_user_id=auth.user.id,
        actor_email=auth.user.email,
    )
    db.commit()
    db.refresh(ps)
    return PlatformSettingsOut.model_validate(ps)


@router.get("/audit-logs", response_model=List[AuditLogOut])
def list_platform_audit_logs(
    organization_id: Optional[uuid.UUID] = Query(default=None),
    action: Optional[str] = Query(default=None),
    limit: int = Query(default=100, ge=1, le=500),
    _: AuthContext = Depends(require_platform_admin),
    db: Session = Depends(get_db),
) -> List[AuditLogOut]:
    query = select(AuditLog)
    if organization_id is not None:
        query = query.where(AuditLog.organization_id == organization_id)
    if action:
        query = query.where(AuditLog.action.ilike(f"%{action.strip()}%"))
    logs = (
        db.execute(query.order_by(AuditLog.created_at.desc()).limit(limit))
        .scalars()
        .all()
    )
    if not logs:
        return []
    org_ids = {item.organization_id for item in logs if item.organization_id is not None}
    org_tz_map = (
        {
            oid: otz
            for oid, otz in db.execute(
                select(Organization.id, Organization.timezone).where(
                    Organization.id.in_(org_ids)
                )
            ).all()
        }
        if org_ids
        else {}
    )
    default_tz: Optional[str] = None
    if any(item.organization_id is None for item in logs):
        default_tz = get_or_create_platform_settings(db).default_timezone

    results: List[AuditLogOut] = []
    for item in logs:
        out = AuditLogOut.model_validate(item)
        out.organization_timezone = (
            org_tz_map.get(item.organization_id)
            if item.organization_id is not None
            else default_tz
        )
        results.append(out)
    return results


@router.get("/users", response_model=List[PlatformUserOut])
def list_platform_users(
    _: AuthContext = Depends(require_platform_admin),
    db: Session = Depends(get_db),
) -> List[PlatformUserOut]:
    users = (
        db.execute(
            select(User)
            .where(User.is_platform_admin.is_(True), User.organization_id.is_(None))
            .order_by(User.created_at.desc())
        )
        .scalars()
        .all()
    )
    return [PlatformUserOut.model_validate(u) for u in users]


@router.post(
    "/users",
    response_model=PlatformUserOut,
    status_code=status.HTTP_201_CREATED,
)
def create_platform_user(
    payload: PlatformUserCreate,
    auth: AuthContext = Depends(require_platform_admin),
    db: Session = Depends(get_db),
) -> PlatformUserOut:
    cleaned_email = payload.email.lower().strip()
    existing = (
        db.execute(select(User).where(User.email == cleaned_email)).scalars().first()
    )
    if existing:
        raise ConflictError("Email is already registered")

    user = User(
        organization_id=None,
        email=cleaned_email,
        full_name=payload.full_name.strip(),
        password_hash=hash_secret(payload.password),
        is_platform_admin=True,
        is_active=True,
    )
    db.add(user)
    db.flush()
    record_audit_log(
        db,
        action="platform.user_created",
        entity_type="user",
        entity_id=str(user.id),
        actor_user_id=auth.user.id,
        actor_email=auth.user.email,
        metadata={"target_email": user.email},
    )
    db.commit()
    db.refresh(user)
    return PlatformUserOut.model_validate(user)


@router.patch("/users/{user_id}", response_model=PlatformUserOut)
def update_platform_user(
    user_id: uuid.UUID,
    payload: PlatformUserUpdate,
    auth: AuthContext = Depends(require_platform_admin),
    db: Session = Depends(get_db),
) -> PlatformUserOut:
    user = db.get(User, user_id)
    if not user or not user.is_platform_admin or user.organization_id is not None:
        raise NotFoundError("Platform user not found")
    if user.id == auth.user.id and payload.is_active is False:
        raise ForbiddenError("You cannot deactivate your own platform account")

    data = payload.model_dump(exclude_unset=True)
    if "full_name" in data and data["full_name"] is not None:
        user.full_name = data["full_name"].strip()
    if "is_active" in data and data["is_active"] is not None:
        user.is_active = data["is_active"]
        if data["is_active"] is False:
            user.token_version += 1
            revoke_user_refresh_tokens(db, user.id)

    record_audit_log(
        db,
        action="platform.user_updated",
        entity_type="user",
        entity_id=str(user.id),
        actor_user_id=auth.user.id,
        actor_email=auth.user.email,
        metadata={"updated_fields": list(data.keys())},
    )
    db.commit()
    db.refresh(user)
    return PlatformUserOut.model_validate(user)
