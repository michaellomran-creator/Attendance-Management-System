from typing import Generator

import pytest
from sqlalchemy import create_engine, func, select
from sqlalchemy.orm import Session, sessionmaker

from app.core.config import DEV_DEFAULT_PLATFORM_ADMIN_PASSWORD, Settings
from app.core.database import Base
from app.core.security import verify_secret
from app.db.seed import seed_initial_platform
from app.models.organization import Organization
from app.models.platform import PlatformSettings
from app.models.user import Permission, Role, User


@pytest.fixture()
def empty_db() -> Generator[Session, None, None]:
    engine = create_engine(
        "sqlite:///:memory:", connect_args={"check_same_thread": False}
    )
    Base.metadata.create_all(bind=engine)
    TestingSession = sessionmaker(
        autocommit=False, autoflush=False, bind=engine, expire_on_commit=False
    )
    session = TestingSession()
    try:
        yield session
    finally:
        session.close()
        Base.metadata.drop_all(bind=engine)


PROD_TEST_DB_URL = "postgresql+psycopg://u:p@db.neon.tech/prod?sslmode=require"
PROD_TEST_SECRET = "prod-test-secret-key-at-least-32-chars-long-999"


def _prod_settings(**overrides) -> Settings:
    return Settings(
        _env_file=None,
        APP_ENV="production",
        DATABASE_URL=PROD_TEST_DB_URL,
        SECRET_KEY=PROD_TEST_SECRET,
        **overrides,
    )


def _assert_nothing_written(db: Session) -> None:
    assert db.execute(select(func.count(Permission.id))).scalar_one() == 0
    assert db.execute(select(func.count(Role.id))).scalar_one() == 0
    assert db.execute(select(func.count(PlatformSettings.id))).scalar_one() == 0
    assert db.execute(select(func.count(User.id))).scalar_one() == 0
    assert db.execute(select(func.count(Organization.id))).scalar_one() == 0


@pytest.mark.parametrize("bad_password", ["", "   "])
def test_production_seed_rejects_missing_or_blank_password_before_writes(
    empty_db: Session, bad_password: str
) -> None:
    cfg = _prod_settings(
        PLATFORM_ADMIN_EMAIL="owner@noramdigital.com",
        PLATFORM_ADMIN_PASSWORD=bad_password,
    )
    with pytest.raises(ValueError) as exc_info:
        seed_initial_platform(empty_db, seed_settings=cfg)

    assert "PLATFORM_ADMIN_PASSWORD" in str(exc_info.value)
    _assert_nothing_written(empty_db)


def test_production_seed_rejects_dev_default_password_without_leaking_secret(
    empty_db: Session,
) -> None:
    # Covers both implicit fallback default and explicit default string
    for cfg in (
        _prod_settings(PLATFORM_ADMIN_EMAIL="owner@noramdigital.com"),
        _prod_settings(
            PLATFORM_ADMIN_EMAIL="owner@noramdigital.com",
            PLATFORM_ADMIN_PASSWORD=DEV_DEFAULT_PLATFORM_ADMIN_PASSWORD,
        ),
    ):
        with pytest.raises(ValueError) as exc_info:
            seed_initial_platform(empty_db, seed_settings=cfg)

        msg = str(exc_info.value)
        assert "development default" in msg
        assert DEV_DEFAULT_PLATFORM_ADMIN_PASSWORD not in msg
        _assert_nothing_written(empty_db)


@pytest.mark.parametrize(
    "weak_password",
    [
        "Short!1a",
        "alllowercase123!",
        "ALLUPPERCASE123!",
        "NoDigitsHere!@#",
        "NoSpecialChars123",
    ],
)
def test_production_seed_rejects_weak_password_and_hides_value(
    empty_db: Session, weak_password: str
) -> None:
    cfg = _prod_settings(
        PLATFORM_ADMIN_EMAIL="owner@noramdigital.com",
        PLATFORM_ADMIN_PASSWORD=weak_password,
    )
    with pytest.raises(ValueError) as exc_info:
        seed_initial_platform(empty_db, seed_settings=cfg)

    msg = str(exc_info.value)
    assert weak_password not in msg
    _assert_nothing_written(empty_db)


@pytest.mark.parametrize("bad_email", ["", "   ", "not-an-email", "admin@"])
def test_production_seed_rejects_invalid_email_before_writes(
    empty_db: Session, bad_email: str
) -> None:
    cfg = _prod_settings(
        PLATFORM_ADMIN_EMAIL=bad_email,
        PLATFORM_ADMIN_PASSWORD="StrongProdPassword!2026#",
    )
    with pytest.raises(ValueError) as exc_info:
        seed_initial_platform(empty_db, seed_settings=cfg)

    assert "PLATFORM_ADMIN_EMAIL" in str(exc_info.value)
    _assert_nothing_written(empty_db)


def test_production_seed_succeeds_with_valid_credentials_and_is_idempotent(
    empty_db: Session,
) -> None:
    strong_pw = "ProdOwner!2026#SecurePass"
    cfg = _prod_settings(
        PLATFORM_ADMIN_EMAIL="Owner@NoramDigital.com",
        PLATFORM_ADMIN_PASSWORD=strong_pw,
        SEED_DEMO_DATA=False,
    )

    admin1 = seed_initial_platform(empty_db, seed_settings=cfg)
    admin2 = seed_initial_platform(empty_db, seed_settings=cfg)

    assert admin1.id == admin2.id
    assert admin1.email == "owner@noramdigital.com"
    assert admin1.is_platform_admin is True
    assert admin1.organization_id is None
    assert verify_secret(strong_pw, admin1.password_hash) is True
    assert empty_db.execute(select(func.count(Permission.id))).scalar_one() > 0
    assert empty_db.execute(select(func.count(PlatformSettings.id))).scalar_one() == 1
    assert empty_db.execute(select(func.count(User.id))).scalar_one() == 1
    assert empty_db.execute(select(func.count(Organization.id))).scalar_one() == 0


def test_development_seed_remains_compatible_with_dev_defaults(
    empty_db: Session,
) -> None:
    dev_cfg = Settings(_env_file=None, APP_ENV="development")
    admin = seed_initial_platform(empty_db, seed_settings=dev_cfg)

    assert admin.email == "platform-admin@noramdigital.com"
    assert admin.is_platform_admin is True
    assert verify_secret(DEV_DEFAULT_PLATFORM_ADMIN_PASSWORD, admin.password_hash)
    assert empty_db.execute(select(func.count(Organization.id))).scalar_one() == 0
