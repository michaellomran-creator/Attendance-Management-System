import uuid

from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import settings
from app.models.attendance import AttendanceSession
from tests.test_auth_and_tenancy import _login, _onboard_two_orgs
from tests.test_phase3_employee_password import _create_shift, _register_terminal


def test_unregistered_revoked_and_cross_org_terminals_cannot_submit_attendance(
    client: TestClient, db: Session
) -> None:
    org_a, org_b, token_a, token_b = _onboard_two_orgs(client, db)
    shift_a = _create_shift(client, token_a, "Front Office Shift")
    emp_res = client.post(
        "/api/v1/employees",
        headers={"Authorization": f"Bearer {token_a}"},
        json={
            "employee_code": "TERM-01",
            "first_name": "Hana",
            "last_name": "Girma",
            "phone_number": "+251911000701",
            "employment_start_date": "2026-01-01",
            "password": "TerminalUser!2026",
        },
    )
    assert emp_res.status_code == 201
    emp_id = emp_res.json()["id"]
    assert (
        client.post(
            "/api/v1/shifts/assignments",
            headers={"Authorization": f"Bearer {token_a}"},
            json={
                "shift_id": shift_a["id"],
                "employee_id": emp_id,
                "effective_from": "2026-01-01",
            },
        ).status_code
        == 201
    )

    # 1. Unregistered device (no token or invalid token) blocked even with valid org slug + credentials
    assert (
        client.get(
            f"/api/v1/attendance/portal/context?org={org_a['slug']}"
        ).status_code
        == 401
    )
    assert (
        client.post(
            "/api/v1/attendance/portal/check-in",
            json={
                "organization_slug": org_a["slug"],
                "shift_id": shift_a["id"],
                "employee_code": "TERM-01",
                "password": "TerminalUser!2026",
            },
        ).status_code
        == 401
    )
    assert (
        client.post(
            "/api/v1/attendance/portal/check-in",
            headers={"X-Terminal-Token": "ntk_invalid_device_secret"},
            json={
                "organization_slug": org_a["slug"],
                "shift_id": shift_a["id"],
                "employee_code": "TERM-01",
                "password": "TerminalUser!2026",
            },
        ).status_code
        == 401
    )

    # 2. Cross-organization terminal cannot load context or submit attendance for Org A
    term_b = _register_terminal(client, token_b, "Beta Desk", "BETA-DESK-01")
    assert (
        client.get(
            f"/api/v1/attendance/portal/context?org={org_a['slug']}",
            headers={"X-Terminal-Token": term_b["terminal_token"]},
        ).status_code
        == 403
    )
    assert (
        client.post(
            "/api/v1/attendance/portal/check-in",
            headers={"X-Terminal-Token": term_b["terminal_token"]},
            json={
                "organization_slug": org_a["slug"],
                "shift_id": shift_a["id"],
                "employee_code": "TERM-01",
                "password": "TerminalUser!2026",
            },
        ).status_code
        == 403
    )

    # 3. Multiple registered terminals per organization work & track distinct terminal_ids
    term_a1 = _register_terminal(client, token_a, "Reception PC", "ALPHA-REC-01")
    term_a2 = _register_terminal(client, token_a, "HR Office PC", "ALPHA-HR-02")

    ci = client.post(
        "/api/v1/attendance/portal/check-in",
        headers={"X-Terminal-Token": term_a1["terminal_token"]},
        json={
            "organization_slug": org_a["slug"],
            "shift_id": shift_a["id"],
            "employee_code": "TERM-01",
            "password": "TerminalUser!2026",
        },
    )
    assert ci.status_code == 200, ci.text
    sess = db.get(AttendanceSession, uuid.UUID(ci.json()["session_id"]))
    assert sess is not None and str(sess.terminal_id) == term_a1["id"]

    co = client.post(
        "/api/v1/attendance/portal/check-out",
        headers={"X-Terminal-Token": term_a2["terminal_token"]},
        json={
            "organization_slug": org_a["slug"],
            "shift_id": shift_a["id"],
            "employee_code": "TERM-01",
            "password": "TerminalUser!2026",
        },
    )
    assert co.status_code == 200, co.text

    # 4. Deactivated terminal cannot submit attendance; reactivating restores it
    tog_off = client.patch(
        f"/api/v1/terminals/{term_a1['id']}/toggle",
        headers={"Authorization": f"Bearer {token_a}"},
    )
    assert tog_off.status_code == 200 and tog_off.json()["is_active"] is False
    assert (
        client.post(
            "/api/v1/attendance/portal/check-in",
            headers={"X-Terminal-Token": term_a1["terminal_token"]},
            json={
                "organization_slug": org_a["slug"],
                "shift_id": shift_a["id"],
                "employee_code": "TERM-01",
                "password": "TerminalUser!2026",
            },
        ).status_code
        == 401
    )

    tog_on = client.patch(
        f"/api/v1/terminals/{term_a1['id']}/toggle",
        headers={"Authorization": f"Bearer {token_a}"},
    )
    assert tog_on.status_code == 200 and tog_on.json()["is_active"] is True

    # 5. Revoked terminal immediately loses authorization AND cannot be reused even if toggled
    rev_res = client.post(
        f"/api/v1/terminals/{term_a1['id']}/revoke",
        headers={"Authorization": f"Bearer {token_a}"},
    )
    assert rev_res.status_code == 200 and rev_res.json()["is_active"] is False
    assert (
        client.get(
            f"/api/v1/attendance/portal/context?org={org_a['slug']}",
            headers={"X-Terminal-Token": term_a1["terminal_token"]},
        ).status_code
        == 401
    )
    assert (
        client.post(
            "/api/v1/attendance/portal/check-in",
            headers={"X-Terminal-Token": term_a1["terminal_token"]},
            json={
                "organization_slug": org_a["slug"],
                "shift_id": shift_a["id"],
                "employee_code": "TERM-01",
                "password": "TerminalUser!2026",
            },
        ).status_code
        == 401
    )
    # Re-activating terminal does NOT restore the revoked token
    client.patch(
        f"/api/v1/terminals/{term_a1['id']}/toggle",
        headers={"Authorization": f"Bearer {token_a}"},
    )
    assert (
        client.get(
            f"/api/v1/attendance/portal/context?org={org_a['slug']}",
            headers={"X-Terminal-Token": term_a1["terminal_token"]},
        ).status_code
        == 401
    )

    # Rotating token issues a brand new valid token while old token remains invalid
    rot = client.post(
        f"/api/v1/terminals/{term_a1['id']}/rotate-token",
        headers={"Authorization": f"Bearer {token_a}"},
    )
    assert rot.status_code == 200
    assert (
        client.get(
            f"/api/v1/attendance/portal/context?org={org_a['slug']}",
            headers={"X-Terminal-Token": rot.json()["terminal_token"]},
        ).status_code
        == 200
    )


def test_maintenance_mode_blocks_org_and_terminal_access_but_allows_platform_admin(
    client: TestClient, db: Session
) -> None:
    org_a, _, token_a, _ = _onboard_two_orgs(client, db)
    terminal = _register_terminal(client, token_a, "Lobby PC", "MAINT-PC-01")
    platform_token = _login(
        client, settings.PLATFORM_ADMIN_EMAIL, settings.PLATFORM_ADMIN_PASSWORD
    )

    # Capture an org refresh token prior to maintenance
    admin_login = client.post(
        "/api/v1/auth/login",
        json={"email": "admin@alpha.example.com", "password": "AlphaPassword!2026"},
    ).json()

    # Enable maintenance mode
    en = client.patch(
        "/api/v1/platform/settings",
        headers={"Authorization": f"Bearer {platform_token}"},
        json={"maintenance_mode": True},
    )
    assert en.status_code == 200 and en.json()["maintenance_mode"] is True

    # Org access, login, refresh, and terminal attendance are blocked (503)
    assert (
        client.get(
            "/api/v1/organizations/profile",
            headers={"Authorization": f"Bearer {token_a}"},
        ).status_code
        == 503
    )
    assert (
        client.post(
            "/api/v1/auth/login",
            json={"email": "admin@alpha.example.com", "password": "AlphaPassword!2026"},
        ).status_code
        == 503
    )
    assert (
        client.post(
            "/api/v1/auth/refresh",
            json={"refresh_token": admin_login["refresh_token"]},
        ).status_code
        == 503
    )
    assert (
        client.get(
            f"/api/v1/attendance/portal/context?org={org_a['slug']}",
            headers={"X-Terminal-Token": terminal["terminal_token"]},
        ).status_code
        == 503
    )

    # Platform Admin remains able to log in, inspect settings, and disable maintenance mode
    plat_token_during = _login(
        client, settings.PLATFORM_ADMIN_EMAIL, settings.PLATFORM_ADMIN_PASSWORD
    )
    assert (
        client.get(
            "/api/v1/platform/settings",
            headers={"Authorization": f"Bearer {plat_token_during}"},
        ).status_code
        == 200
    )
    dis = client.patch(
        "/api/v1/platform/settings",
        headers={"Authorization": f"Bearer {plat_token_during}"},
        json={"maintenance_mode": False},
    )
    assert dis.status_code == 200 and dis.json()["maintenance_mode"] is False

    # Normal organization and terminal access immediately resumes
    assert (
        client.get(
            "/api/v1/organizations/profile",
            headers={"Authorization": f"Bearer {token_a}"},
        ).status_code
        == 200
    )
    assert (
        client.get(
            f"/api/v1/attendance/portal/context?org={org_a['slug']}",
            headers={"X-Terminal-Token": terminal["terminal_token"]},
        ).status_code
        == 200
    )
