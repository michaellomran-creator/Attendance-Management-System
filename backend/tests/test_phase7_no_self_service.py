import uuid

from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.attendance import AttendanceSession
from tests.test_auth_and_tenancy import _login, _onboard_two_orgs
from tests.test_phase3_employee_password import _create_shift, _register_terminal


def test_employee_self_service_attendance_endpoints_removed_and_terminal_enforced(
    client: TestClient, db: Session
) -> None:
    org_a, org_b, token_a, token_b = _onboard_two_orgs(client, db)
    shift_a = _create_shift(client, token_a, "Front Desk Morning")
    term_a = _register_terminal(client, token_a, "Reception PC", "P7-ALPHA-1")
    term_b = _register_terminal(client, token_b, "Beta PC", "P7-BETA-1")
    hdr_a = {"X-Terminal-Token": term_a["terminal_token"]}
    hdr_b = {"X-Terminal-Token": term_b["terminal_token"]}

    emp_res = client.post(
        "/api/v1/employees",
        headers={"Authorization": f"Bearer {token_a}"},
        json={
            "employee_code": "P7-001",
            "first_name": "Meron",
            "last_name": "Tesfaye",
            "email": "meron.p7@alpha.example.com",
            "phone_number": "+251911000777",
            "employment_start_date": "2026-01-01",
            "password": "EmployeePortal!2026",
            "pin": "4567",
            "create_user_account": True,
            "user_password": "EmployeeWeb!2026",
        },
    )
    assert emp_res.status_code == 201, emp_res.text
    emp_id = emp_res.json()["id"]

    assign = client.post(
        "/api/v1/shifts/assignments",
        headers={"Authorization": f"Bearer {token_a}"},
        json={
            "shift_id": shift_a["id"],
            "employee_id": emp_id,
            "effective_from": "2026-01-01",
        },
    )
    assert assign.status_code == 201

    emp_web_token = _login(client, "meron.p7@alpha.example.com", "EmployeeWeb!2026")
    me = client.get(
        "/api/v1/auth/me", headers={"Authorization": f"Bearer {emp_web_token}"}
    )
    assert me.status_code == 200
    assert "attendance:record_own" not in me.json()["permissions"]

    # 1. Former /attendance/my/* self-service endpoints must all reject/return 404
    assert (
        client.get(
            "/api/v1/attendance/my/status",
            headers={"Authorization": f"Bearer {emp_web_token}"},
        ).status_code
        == 404
    )
    for path in [
        "/api/v1/attendance/my/check-in",
        "/api/v1/attendance/my/check-out",
        "/api/v1/attendance/my/break/start",
        "/api/v1/attendance/my/break/end",
    ]:
        assert (
            client.post(
                path, headers={"Authorization": f"Bearer {emp_web_token}"}
            ).status_code
            == 404
        )
        assert (
            client.post(
                path, headers={"Authorization": f"Bearer {token_a}"}
            ).status_code
            == 404
        )

    # Confirm zero sessions were created via self-service bypass
    assert (
        db.execute(
            select(AttendanceSession).where(
                AttendanceSession.employee_id == uuid.UUID(emp_id)
            )
        )
        .scalars()
        .all()
        == []
    )

    # 2. Legacy PIN endpoints also require an active registered terminal
    assert (
        client.get("/api/v1/terminals/kiosk/info").status_code == 401
    )
    assert (
        client.post(
            "/api/v1/terminals/kiosk/check-in",
            json={"employee_code": "P7-001", "pin": "4567"},
        ).status_code
        == 401
    )
    # Cross-org terminal cannot record legacy PIN attendance for Org A employee
    assert (
        client.post(
            "/api/v1/terminals/kiosk/check-in",
            headers=hdr_b,
            json={"employee_code": "P7-001", "pin": "4567"},
        ).status_code
        == 401
    )

    # 3. Registered terminal workflow (Employee ID + Password) succeeds
    ci = client.post(
        "/api/v1/attendance/portal/check-in",
        headers=hdr_a,
        json={
            "organization_slug": org_a["slug"],
            "shift_id": shift_a["id"],
            "employee_code": "P7-001",
            "password": "EmployeePortal!2026",
        },
    )
    assert ci.status_code == 200, ci.text

    co = client.post(
        "/api/v1/attendance/portal/check-out",
        headers=hdr_a,
        json={
            "organization_slug": org_a["slug"],
            "shift_id": shift_a["id"],
            "employee_code": "P7-001",
            "password": "EmployeePortal!2026",
        },
    )
    assert co.status_code == 200, co.text

    # 4. Deactivated and revoked terminals fail on both portal and legacy PIN routes
    client.patch(
        f"/api/v1/terminals/{term_a['id']}/toggle",
        headers={"Authorization": f"Bearer {token_a}"},
    )
    assert (
        client.post(
            "/api/v1/attendance/portal/check-in",
            headers=hdr_a,
            json={
                "organization_slug": org_a["slug"],
                "shift_id": shift_a["id"],
                "employee_code": "P7-001",
                "password": "EmployeePortal!2026",
            },
        ).status_code
        == 401
    )
    assert (
        client.post(
            "/api/v1/terminals/kiosk/check-in",
            headers=hdr_a,
            json={"employee_code": "P7-001", "pin": "4567"},
        ).status_code
        == 401
    )

    client.post(
        f"/api/v1/terminals/{term_a['id']}/revoke",
        headers={"Authorization": f"Bearer {token_a}"},
    )
    assert (
        client.post(
            "/api/v1/attendance/portal/check-in",
            headers=hdr_a,
            json={
                "organization_slug": org_a["slug"],
                "shift_id": shift_a["id"],
                "employee_code": "P7-001",
                "password": "EmployeePortal!2026",
            },
        ).status_code
        == 401
    )
