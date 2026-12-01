from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.config import settings
from app.models.organization import Organization
from app.models.platform import AuditLog
from app.models.user import Permission, User


def _login(client: TestClient, email: str, password: str) -> str:
    res = client.post(
        "/api/v1/auth/login", json={"email": email, "password": password}
    )
    assert res.status_code == 200, res.text
    return res.json()["access_token"]


def _onboard_two_orgs(client: TestClient, db: Session) -> tuple[dict, dict, str, str]:
    platform_token = _login(
        client, settings.PLATFORM_ADMIN_EMAIL, settings.PLATFORM_ADMIN_PASSWORD
    )

    org_a_res = client.post(
        "/api/v1/platform/organizations",
        headers={"Authorization": f"Bearer {platform_token}"},
        json={
            "name": "Alpha Hotel",
            "organization_type": "hotel",
            "contact_person": "Alice",
            "business_email": "alpha@hotel.example.com",
            "phone_number": "+251911111111",
            "country": "Ethiopia",
            "timezone": "Africa/Addis_Ababa",
            "admin_full_name": "Alpha Admin",
            "admin_email": "admin@alpha.example.com",
            "admin_password": "AlphaPassword!2026",
        },
    )
    assert org_a_res.status_code == 201, org_a_res.text

    org_b_res = client.post(
        "/api/v1/platform/organizations",
        headers={"Authorization": f"Bearer {platform_token}"},
        json={
            "name": "Beta Hospital",
            "organization_type": "hospital",
            "contact_person": "Bob",
            "business_email": "beta@hospital.example.com",
            "phone_number": "+251922222222",
            "country": "Ethiopia",
            "timezone": "Africa/Addis_Ababa",
            "admin_full_name": "Beta Admin",
            "admin_email": "admin@beta.example.com",
            "admin_password": "BetaPassword!2026",
        },
    )
    assert org_b_res.status_code == 201, org_b_res.text

    token_a = _login(client, "admin@alpha.example.com", "AlphaPassword!2026")
    token_b = _login(client, "admin@beta.example.com", "BetaPassword!2026")
    return org_a_res.json(), org_b_res.json(), token_a, token_b


def test_seed_initial_platform_without_plans_or_demo_data(db: Session) -> None:
    # conftest runs seed_initial_platform(session)
    perm_count = db.execute(select(func.count(Permission.id))).scalar_one()
    org_count = db.execute(select(func.count(Organization.id))).scalar_one()
    admin = db.execute(
        select(User).where(User.email == settings.PLATFORM_ADMIN_EMAIL.lower())
    ).scalar_one_or_none()
    assert perm_count > 0
    assert org_count == 0
    assert admin is not None and admin.is_platform_admin is True


def test_tenant_isolation_employees_attendance_and_reports(
    client: TestClient, db: Session
) -> None:
    _, _, token_a, token_b = _onboard_two_orgs(client, db)

    # Org A registers an employee (no subscription limits)
    emp_a_res = client.post(
        "/api/v1/employees",
        headers={"Authorization": f"Bearer {token_a}"},
        json={
            "employee_code": "A-001",
            "first_name": "Abebe",
            "last_name": "Tesfaye",
            "phone_number": "+251911000011",
            "employment_start_date": "2026-01-01",
            "pin": "1234",
        },
    )
    assert emp_a_res.status_code == 201, emp_a_res.text
    emp_a_id = emp_a_res.json()["id"]

    # Org B cannot list, read, or update Org A's employee
    list_b = client.get(
        "/api/v1/employees", headers={"Authorization": f"Bearer {token_b}"}
    )
    assert list_b.status_code == 200
    assert list_b.json()["total"] == 0

    get_b = client.get(
        f"/api/v1/employees/{emp_a_id}",
        headers={"Authorization": f"Bearer {token_b}"},
    )
    assert get_b.status_code == 404

    patch_b = client.patch(
        f"/api/v1/employees/{emp_a_id}",
        headers={"Authorization": f"Bearer {token_b}"},
        json={"first_name": "Hacked"},
    )
    assert patch_b.status_code == 404

    # Org A registers a terminal and checks in employee A-001
    term_res = client.post(
        "/api/v1/terminals",
        headers={"Authorization": f"Bearer {token_a}"},
        json={"name": "Lobby Tablet", "device_identifier": "ALPHA-TAB-01"},
    )
    assert term_res.status_code == 201
    term_token = term_res.json()["terminal_token"]

    ci_res = client.post(
        "/api/v1/terminals/kiosk/check-in",
        headers={"X-Terminal-Token": term_token},
        json={"employee_code": "A-001", "pin": "1234"},
    )
    assert ci_res.status_code == 200, ci_res.text

    # Org B cannot see Org A's attendance sessions or export Org A's reports
    sess_b = client.get(
        "/api/v1/attendance/sessions",
        headers={"Authorization": f"Bearer {token_b}"},
    )
    assert sess_b.status_code == 200
    assert len(sess_b.json()) == 0

    rep_b = client.get(
        "/api/v1/reports/daily",
        headers={"Authorization": f"Bearer {token_b}"},
    )
    assert rep_b.status_code == 200
    assert len(rep_b.json()) == 0


def test_department_manager_scoping(client: TestClient, db: Session) -> None:
    _, _, token_a, _ = _onboard_two_orgs(client, db)

    d1 = client.post(
        "/api/v1/organizations/departments",
        headers={"Authorization": f"Bearer {token_a}"},
        json={"name": "Housekeeping"},
    ).json()
    d2 = client.post(
        "/api/v1/organizations/departments",
        headers={"Authorization": f"Bearer {token_a}"},
        json={"name": "Engineering"},
    ).json()

    e1 = client.post(
        "/api/v1/employees",
        headers={"Authorization": f"Bearer {token_a}"},
        json={
            "employee_code": "HK-01",
            "first_name": "Hanna",
            "last_name": "Girma",
            "phone_number": "+251911000021",
            "department_id": d1["id"],
            "employment_start_date": "2026-01-01",
            "pin": "1111",
        },
    ).json()
    e2 = client.post(
        "/api/v1/employees",
        headers={"Authorization": f"Bearer {token_a}"},
        json={
            "employee_code": "ENG-01",
            "first_name": "Yonas",
            "last_name": "Mulu",
            "phone_number": "+251911000022",
            "department_id": d2["id"],
            "employment_start_date": "2026-01-01",
            "pin": "2222",
        },
    ).json()

    # Create department manager assigned ONLY to Housekeeping (d1)
    mgr_res = client.post(
        "/api/v1/organizations/users",
        headers={"Authorization": f"Bearer {token_a}"},
        json={
            "full_name": "HK Supervisor",
            "email": "hk-mgr@alpha.example.com",
            "password": "ManagerPassword!2026",
            "role_code": "department_manager",
            "assigned_department_ids": [d1["id"]],
        },
    )
    assert mgr_res.status_code == 201

    mgr_token = _login(client, "hk-mgr@alpha.example.com", "ManagerPassword!2026")
    emp_list = client.get(
        "/api/v1/employees", headers={"Authorization": f"Bearer {mgr_token}"}
    ).json()
    assert emp_list["total"] == 1
    assert emp_list["items"][0]["id"] == e1["id"]

    # Direct read of Engineering employee is forbidden
    forbidden_res = client.get(
        f"/api/v1/employees/{e2['id']}",
        headers={"Authorization": f"Bearer {mgr_token}"},
    )
    assert forbidden_res.status_code == 403


def test_cross_tenant_fk_injection_and_manual_org_lifecycle(
    client: TestClient, db: Session
) -> None:
    org_a, _, token_a, token_b = _onboard_two_orgs(client, db)
    platform_token = _login(
        client, settings.PLATFORM_ADMIN_EMAIL, settings.PLATFORM_ADMIN_PASSWORD
    )

    # Org B creates a department and position
    dept_b = client.post(
        "/api/v1/organizations/departments",
        headers={"Authorization": f"Bearer {token_b}"},
        json={"name": "Radiology"},
    ).json()
    pos_b = client.post(
        "/api/v1/organizations/positions",
        headers={"Authorization": f"Bearer {token_b}"},
        json={"title": "Radiologist"},
    ).json()

    # Org A cannot attach Org B's department or position to an Org A employee
    bad_emp = client.post(
        "/api/v1/employees",
        headers={"Authorization": f"Bearer {token_a}"},
        json={
            "employee_code": "A-900",
            "first_name": "Test",
            "last_name": "Cross",
            "phone_number": "+251911000900",
            "position_id": pos_b["id"],
            "employment_start_date": "2026-01-01",
            "pin": "1234",
        },
    )
    assert bad_emp.status_code == 404

    # Org A cannot assign Org B's department to an Org A user
    bad_user = client.post(
        "/api/v1/organizations/users",
        headers={"Authorization": f"Bearer {token_a}"},
        json={
            "full_name": "Cross Manager",
            "email": "cross@alpha.example.com",
            "password": "ManagerPassword!2026",
            "role_code": "department_manager",
            "assigned_department_ids": [dept_b["id"]],
        },
    )
    assert bad_user.status_code == 404

    # Register terminal for Org A before suspension
    term_res = client.post(
        "/api/v1/terminals",
        headers={"Authorization": f"Bearer {token_a}"},
        json={"name": "Front Terminal", "device_identifier": "ALPHA-TERM-09"},
    )
    assert term_res.status_code == 201
    term_token = term_res.json()["terminal_token"]

    # Manual suspension by Platform Admin blocks user API, login, and terminal auth
    suspend_res = client.patch(
        f"/api/v1/platform/organizations/{org_a['id']}/status",
        headers={"Authorization": f"Bearer {platform_token}"},
        json={"status": "suspended", "reason": "Manual agreement hold"},
    )
    assert suspend_res.status_code == 200
    assert suspend_res.json()["status"] == "suspended"

    assert (
        client.get(
            "/api/v1/employees", headers={"Authorization": f"Bearer {token_a}"}
        ).status_code
        == 403
    )
    assert (
        client.post(
            "/api/v1/auth/login",
            json={"email": "admin@alpha.example.com", "password": "AlphaPassword!2026"},
        ).status_code
        == 403
    )
    assert (
        client.get(
            "/api/v1/terminals/kiosk/info", headers={"X-Terminal-Token": term_token}
        ).status_code
        == 403
    )

    # Manual deactivation also blocks access
    deactivate_res = client.patch(
        f"/api/v1/platform/organizations/{org_a['id']}/status",
        headers={"Authorization": f"Bearer {platform_token}"},
        json={"status": "inactive", "reason": "Contract ended"},
    )
    assert deactivate_res.status_code == 200
    assert deactivate_res.json()["status"] == "inactive"
    assert (
        client.get(
            "/api/v1/employees", headers={"Authorization": f"Bearer {token_a}"}
        ).status_code
        == 403
    )

    # Manual reactivation restores user & terminal access
    activate_res = client.patch(
        f"/api/v1/platform/organizations/{org_a['id']}/status",
        headers={"Authorization": f"Bearer {platform_token}"},
        json={"status": "active", "reason": "Agreement renewed"},
    )
    assert activate_res.status_code == 200
    assert activate_res.json()["status"] == "active"
    assert (
        client.get(
            "/api/v1/employees", headers={"Authorization": f"Bearer {token_a}"}
        ).status_code
        == 200
    )
    assert (
        client.get(
            "/api/v1/terminals/kiosk/info", headers={"X-Terminal-Token": term_token}
        ).status_code
        == 200
    )

    # Verify status changes are recorded in audit_logs
    status_audits = (
        db.execute(
            select(AuditLog).where(
                AuditLog.action == "platform.organization_status_updated",
                AuditLog.entity_id == org_a["id"],
            )
        )
        .scalars()
        .all()
    )
    assert len(status_audits) == 3


def test_cors_allows_production_vercel_origin_and_blocks_untrusted(
    client: TestClient,
) -> None:
    allowed = client.options(
        "/api/v1/auth/login",
        headers={
            "Origin": "https://staff-attendance-brown.vercel.app",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type",
        },
    )
    assert allowed.status_code == 200
    assert (
        allowed.headers.get("access-control-allow-origin")
        == "https://staff-attendance-brown.vercel.app"
    )
    assert allowed.headers.get("access-control-allow-credentials") == "true"

    for untrusted_origin in (
        "https://evil-test.vercel.app",
        "https://random-preview-123.vercel.app",
        "https://staff-attendance-brown.vercel.app.evil.vercel.app",
        "https://evil-untrusted-origin.example.com",
    ):
        disallowed = client.options(
            "/api/v1/auth/login",
            headers={
                "Origin": untrusted_origin,
                "Access-Control-Request-Method": "POST",
            },
        )
        assert disallowed.status_code == 400
        assert disallowed.headers.get("access-control-allow-origin") is None


def test_cors_missing_or_empty_regex_never_restores_wildcard_and_restricts_credentials() -> None:
    from app.core.config import Settings
    from app.main import create_app, resolve_cors_options

    for regex_value in (None, "", "   "):
        cfg = (
            Settings(_env_file=None)
            if regex_value is None
            else Settings(_env_file=None, BACKEND_CORS_ORIGIN_REGEX=regex_value)
        )
        assert cfg.BACKEND_CORS_ORIGIN_REGEX is None
        cors_opts = resolve_cors_options(cfg)
        assert cors_opts["allow_origin_regex"] is None
        assert cors_opts["allow_credentials"] is True

        with TestClient(create_app(cfg)) as isolated_client:
            ok_res = isolated_client.options(
                "/api/v1/auth/login",
                headers={
                    "Origin": "https://staff-attendance-brown.vercel.app",
                    "Access-Control-Request-Method": "POST",
                },
            )
            assert ok_res.status_code == 200
            assert (
                ok_res.headers.get("access-control-allow-origin")
                == "https://staff-attendance-brown.vercel.app"
            )
            assert ok_res.headers.get("access-control-allow-credentials") == "true"

            for bad_origin in (
                "https://evil-test.vercel.app",
                "https://any-other-app.vercel.app",
            ):
                bad_res = isolated_client.options(
                    "/api/v1/auth/login",
                    headers={
                        "Origin": bad_origin,
                        "Access-Control-Request-Method": "POST",
                    },
                )
                assert bad_res.status_code == 400
                assert bad_res.headers.get("access-control-allow-origin") is None

    wildcard_cfg = Settings(_env_file=None, BACKEND_CORS_ORIGINS="*")
    wildcard_opts = resolve_cors_options(wildcard_cfg)
    assert wildcard_opts["allow_origins"] == ["*"]
    assert wildcard_opts["allow_origin_regex"] is None
    assert wildcard_opts["allow_credentials"] is False

    with TestClient(create_app(wildcard_cfg)) as wildcard_client:
        res = wildcard_client.options(
            "/api/v1/auth/login",
            headers={
                "Origin": "https://evil-test.vercel.app",
                "Access-Control-Request-Method": "POST",
            },
        )
        assert res.headers.get("access-control-allow-credentials") is None

    empty_origins_cfg = Settings(_env_file=None, BACKEND_CORS_ORIGINS="")
    empty_opts = resolve_cors_options(empty_origins_cfg)
    assert empty_opts["allow_origins"] == []
    assert empty_opts["allow_origin_regex"] is None
    assert empty_opts["allow_credentials"] is False


def test_cors_configured_regex_cannot_grant_arbitrary_vercel_preview_access() -> None:
    from app.core.config import Settings
    from app.main import create_app, resolve_cors_options

    for app_env in ("production", "development"):
        extra = (
            {
                "DATABASE_URL": "postgresql+psycopg://u:p@db.neon.tech/prod?sslmode=require",
                "SECRET_KEY": "prod-test-secret-key-at-least-32-chars-long-999",
            }
            if app_env == "production"
            else {}
        )
        cfg = Settings(
            _env_file=None,
            APP_ENV=app_env,
            BACKEND_CORS_ORIGIN_REGEX=r"^https://.*\.vercel\.app$",
            **extra,
        )
        cors_opts = resolve_cors_options(cfg)
        assert cors_opts["allow_origin_regex"] is None
        assert cors_opts["allow_credentials"] is True

        with TestClient(create_app(cfg)) as isolated_client:
            prod_res = isolated_client.options(
                "/api/v1/auth/login",
                headers={
                    "Origin": "https://staff-attendance-brown.vercel.app",
                    "Access-Control-Request-Method": "POST",
                },
            )
            assert prod_res.status_code == 200
            assert (
                prod_res.headers.get("access-control-allow-origin")
                == "https://staff-attendance-brown.vercel.app"
            )
            assert prod_res.headers.get("access-control-allow-credentials") == "true"

            for preview_origin in (
                "https://evil-test.vercel.app",
                "https://staff-attendance-brown-git-main-team.vercel.app",
                "https://preview-12345.vercel.app",
            ):
                bad_res = isolated_client.options(
                    "/api/v1/auth/login",
                    headers={
                        "Origin": preview_origin,
                        "Access-Control-Request-Method": "POST",
                    },
                )
                assert bad_res.status_code == 400
                assert bad_res.headers.get("access-control-allow-origin") is None
