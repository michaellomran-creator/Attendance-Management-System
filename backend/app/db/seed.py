from datetime import date, time
from typing import Optional

from email_validator import EmailNotValidError, validate_email
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import (
    DEV_DEFAULT_PLATFORM_ADMIN_PASSWORD,
    Settings,
    settings,
)
from app.core.database import SessionLocal
from app.core.security import hash_secret
from app.models.employee import Employee, EmployeeCredential
from app.models.organization import Department, Location, Organization
from app.models.shift import Shift, ShiftAssignment
from app.models.user import User, UserRole
from app.schemas.platform import OrganizationOnboardRequest
from app.services.platform_service import (
    get_or_create_platform_settings,
    onboard_organization,
)
from app.services.rbac_service import ensure_platform_roles

MIN_PRODUCTION_ADMIN_PASSWORD_LENGTH = 12
MAX_PRODUCTION_ADMIN_PASSWORD_LENGTH = 128


def validate_seed_credentials(seed_settings: Settings) -> None:
    """Reject missing, default, or weak Platform Admin credentials when APP_ENV=production."""
    if seed_settings.APP_ENV.strip().lower() != "production":
        return

    email_raw = (seed_settings.PLATFORM_ADMIN_EMAIL or "").strip()
    if not email_raw:
        raise ValueError(
            "Refusing production seed: PLATFORM_ADMIN_EMAIL must be set and non-empty when APP_ENV=production."
        )
    try:
        validate_email(email_raw, check_deliverability=False)
    except EmailNotValidError as exc:
        raise ValueError(
            "Refusing production seed: PLATFORM_ADMIN_EMAIL must be a valid email address when APP_ENV=production."
        ) from exc

    password = seed_settings.PLATFORM_ADMIN_PASSWORD or ""
    if not password.strip():
        raise ValueError(
            "Refusing production seed: PLATFORM_ADMIN_PASSWORD must be set and non-empty when APP_ENV=production."
        )
    if (
        password == DEV_DEFAULT_PLATFORM_ADMIN_PASSWORD
        or password.strip() == DEV_DEFAULT_PLATFORM_ADMIN_PASSWORD
    ):
        raise ValueError(
            "Refusing production seed: PLATFORM_ADMIN_PASSWORD cannot use the development default password when APP_ENV=production."
        )
    if (
        len(password) < MIN_PRODUCTION_ADMIN_PASSWORD_LENGTH
        or len(password) > MAX_PRODUCTION_ADMIN_PASSWORD_LENGTH
    ):
        raise ValueError(
            f"Refusing production seed: PLATFORM_ADMIN_PASSWORD must be between {MIN_PRODUCTION_ADMIN_PASSWORD_LENGTH} and {MAX_PRODUCTION_ADMIN_PASSWORD_LENGTH} characters when APP_ENV=production."
        )
    has_upper = any(c.isupper() for c in password)
    has_lower = any(c.islower() for c in password)
    has_digit = any(c.isdigit() for c in password)
    has_symbol = any(not c.isalnum() and not c.isspace() for c in password)
    if not (has_upper and has_lower and has_digit and has_symbol):
        raise ValueError(
            "Refusing production seed: PLATFORM_ADMIN_PASSWORD must include uppercase, lowercase, digit, and special characters when APP_ENV=production."
        )


def seed_initial_platform(
    db: Session, seed_settings: Optional[Settings] = None
) -> User:
    """Seed platform permissions, platform owner role, platform settings, and owner account."""
    cfg = seed_settings or settings
    validate_seed_credentials(cfg)

    platform_role = ensure_platform_roles(db)
    get_or_create_platform_settings(db)

    admin_email = cfg.PLATFORM_ADMIN_EMAIL.strip().lower()
    admin = (
        db.execute(select(User).where(User.email == admin_email))
        .scalars()
        .first()
    )
    if not admin:
        admin = User(
            organization_id=None,
            email=admin_email,
            full_name="NORAM Platform Administrator",
            password_hash=hash_secret(cfg.PLATFORM_ADMIN_PASSWORD),
            is_platform_admin=True,
            is_active=True,
        )
        db.add(admin)
        db.flush()
        db.add(UserRole(user_id=admin.id, role_id=platform_role.id))

    db.commit()
    db.refresh(admin)
    return admin


def seed_demonstration_data(db: Session, platform_admin: User) -> None:
    """
    DEVELOPMENT DEMONSTRATION DATA ONLY.
    Populates a sample organization (Hotel) to demonstrate multi-tenancy.
    """
    existing = (
        db.execute(
            select(Organization).where(
                Organization.business_email == "demo-hotel@noramdigital.com"
            )
        )
        .scalars()
        .first()
    )
    if existing:
        return

    hotel = onboard_organization(
        db,
        OrganizationOnboardRequest(
            name="[DEMO] Abyssinia Grand Hotel",
            organization_type="hotel",
            contact_person="Dawit Tadesse",
            business_email="demo-hotel@noramdigital.com",
            phone_number="+251911223344",
            country="Ethiopia",
            timezone="Africa/Addis_Ababa",
            address="Bole Sub-City, Addis Ababa",
            estimated_employees=35,
            admin_full_name="Dawit Tadesse (Demo Admin)",
            admin_email="hotel-admin@noramdigital.com",
            admin_password="DemoHotelAdmin!2026",
        ),
        actor_user_id=platform_admin.id,
        actor_email=platform_admin.email,
    )

    dept_front = Department(
        organization_id=hotel.id, name="Front Desk", code="FD"
    )
    dept_kitchen = Department(
        organization_id=hotel.id, name="Kitchen & Dining", code="KD"
    )
    loc_main = Location(
        organization_id=hotel.id, name="Main Lobby", code="LOBBY"
    )
    db.add_all([dept_front, dept_kitchen, loc_main])
    db.flush()

    morning_shift = Shift(
        organization_id=hotel.id,
        name="Morning Shift",
        shift_type="morning",
        start_time=time(8, 0),
        end_time=time(16, 0),
        crosses_midnight=False,
        grace_period_minutes=10,
        expected_work_minutes=480,
    )
    night_shift = Shift(
        organization_id=hotel.id,
        name="Night Reception",
        shift_type="night",
        start_time=time(22, 0),
        end_time=time(6, 0),
        crosses_midnight=True,
        grace_period_minutes=10,
        expected_work_minutes=480,
    )
    db.add_all([morning_shift, night_shift])
    db.flush()

    emp1 = Employee(
        organization_id=hotel.id,
        employee_code="HTL-001",
        first_name="Sara",
        last_name="Bekele",
        phone_number="+251911000101",
        department_id=dept_front.id,
        location_id=loc_main.id,
        employment_type="full_time",
        employment_start_date=date(2026, 1, 1),
        employment_status="active",
    )
    db.add(emp1)
    db.flush()
    db.add(
        EmployeeCredential(
            organization_id=hotel.id,
            employee_id=emp1.id,
            pin_hash=hash_secret("1234"),
        )
    )
    db.add(
        ShiftAssignment(
            organization_id=hotel.id,
            shift_id=morning_shift.id,
            employee_id=emp1.id,
            effective_from=date(2026, 1, 1),
        )
    )
    db.commit()


if __name__ == "__main__":
    validate_seed_credentials(settings)
    with SessionLocal() as db:
        admin = seed_initial_platform(db)
        if settings.SEED_DEMO_DATA:
            seed_demonstration_data(db, admin)
        print("Database seed completed.")
