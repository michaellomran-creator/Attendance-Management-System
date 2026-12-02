import uuid

from fastapi.testclient import TestClient
import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.exceptions import UnauthorizedError
from app.core.security import rate_limiter, verify_secret
from app.models.employee import EmployeeCredential
from app.models.user import User
from app.services.attendance_service import perform_check_in
from tests.test_auth_and_tenancy import _login, _onboard_two_orgs


def _create_shift(
    client: TestClient, token: str, name: str, start: str = "08:00:00", end: str = "16:00:00"
) -> dict:
    res = client.post(
        "/api/v1/shifts",
        headers={"Authorization": f"Bearer {token}"},
        json={
            "name": name,
            "shift_type": "morning",
            "start_time": start,
            "end_time": end,
            "grace_period_minutes": 10,
            "expected_work_minutes": 480,
            "break_duration_minutes": 60,
        },
    )
    assert res.status_code == 201, res.text
    return res.json()


def _register_terminal(
    client: TestClient, admin_token: str, name: str = "Reception Desk PC", device_id: str = "DEV-001"
) -> dict:
    res = client.post(
        "/api/v1/terminals",
        headers={"Authorization": f"Bearer {admin_token}"},
        json={"name": name, "device_identifier": device_id},
    )
    assert res.status_code == 201, res.text
    return res.json()


def test_employee_created_with_password_only_and_reset_preserves_pin(
    client: TestClient, db: Session
) -> None:
    org_a, _, token_a, _ = _onboard_two_orgs(client, db)
    shift = _create_shift(client, token_a, "Morning Reception")
    terminal = _register_terminal(client, token_a, "Front Desk", "FRONT-01")
    term_headers = {"X-Terminal-Token": terminal["terminal_token"]}

    # Missing both password and PIN fails validation
    bad_emp = client.post(
        "/api/v1/employees",
        headers={"Authorization": f"Bearer {token_a}"},
        json={
            "employee_code": "NO-CRED-1",
            "first_name": "No",
            "last_name": "Cred",
            "phone_number": "+251911000001",
            "employment_start_date": "2026-01-01",
        },
    )
    assert bad_emp.status_code == 422

    # Create employee with password only (no PIN provided)
    emp_res = client.post(
        "/api/v1/employees",
        headers={"Authorization": f"Bearer {token_a}"},
        json={
            "employee_code": "HTL-101",
            "first_name": "Selam",
            "last_name": "Bekele",
            "phone_number": "+251911000101",
            "employment_start_date": "2026-01-01",
            "password": "HotelStaff!2026",
        },
    )
    assert emp_res.status_code == 201, emp_res.text
    emp_id = uuid.UUID(emp_res.json()["id"])

    cred = db.execute(
        select(EmployeeCredential).where(EmployeeCredential.employee_id == emp_id)
    ).scalar_one()
    assert cred.password_hash is not None
    assert cred.password_hash.startswith("$argon2id$")
    assert verify_secret("HotelStaff!2026", cred.password_hash)
    assert cred.pin_hash  # NOT NULL placeholder preserved
    assert emp_res.json()["has_portal_password"] is True

    # Password-only employee cannot authenticate through legacy PIN flow
    with pytest.raises(UnauthorizedError):
        perform_check_in(
            db,
            organization_id=uuid.UUID(org_a["id"]),
            employee_code="HTL-101",
            pin="1234",
        )

    assign = client.post(
        "/api/v1/shifts/assignments",
        headers={"Authorization": f"Bearer {token_a}"},
        json={
            "shift_id": shift["id"],
            "employee_id": str(emp_id),
            "effective_from": "2026-01-01",
        },
    )
    assert assign.status_code == 201, assign.text

    # Update both password and PIN, then verify both portal password and terminal PIN still work
    upd = client.patch(
        f"/api/v1/employees/{emp_id}",
        headers={"Authorization": f"Bearer {token_a}"},
        json={"new_password": "NewHotelPass!2026", "new_pin": "6543"},
    )
    assert upd.status_code == 200, upd.text

    # Portal check-in with new password
    ci = client.post(
        "/api/v1/attendance/portal/check-in",
        headers=term_headers,
        json={
            "organization_slug": org_a["slug"],
            "shift_id": shift["id"],
            "employee_code": "HTL-101",
            "password": "NewHotelPass!2026",
        },
    )
    assert ci.status_code == 200, ci.text

    # Portal check-out with new password
    co = client.post(
        "/api/v1/attendance/portal/check-out",
        headers=term_headers,
        json={
            "organization_slug": org_a["slug"],
            "shift_id": shift["id"],
            "employee_code": "HTL-101",
            "password": "NewHotelPass!2026",
        },
    )
    assert co.status_code == 200, co.text

    # Legacy terminal PIN check-in remains functional
    pin_ci = perform_check_in(
        db,
        organization_id=uuid.UUID(org_a["id"]),
        employee_code="HTL-101",
        pin="6543",
    )
    assert pin_ci.action == "check_in"


def test_portal_context_filters_inactive_shifts_and_blocks_suspended_or_unknown_org(
    client: TestClient, db: Session
) -> None:
    org_a, _, token_a, _ = _onboard_two_orgs(client, db)
    active_shift = _create_shift(client, token_a, "Day Shift", "07:00:00", "15:00:00")
    inactive_shift = _create_shift(client, token_a, "Seasonal Shift", "15:00:00", "23:00:00")
    terminal = _register_terminal(client, token_a, "HR Office", "HR-01")
    term_headers = {"X-Terminal-Token": terminal["terminal_token"]}

    deact = client.patch(
        f"/api/v1/shifts/{inactive_shift['id']}",
        headers={"Authorization": f"Bearer {token_a}"},
        json={"is_active": False},
    )
    assert deact.status_code == 200

    ctx = client.get(
        f"/api/v1/attendance/portal/context?org={org_a['slug']}",
        headers=term_headers,
    )
    assert ctx.status_code == 200, ctx.text
    body = ctx.json()
    assert set(body.keys()) == {
        "organization_name",
        "organization_slug",
        "organization_timezone",
        "terminal_name",
        "location_name",
        "shifts",
        "server_time_utc",
    }
    assert body["organization_slug"] == org_a["slug"]
    assert body["terminal_name"] == "HR Office"
    assert [s["id"] for s in body["shifts"]] == [active_shift["id"]]
    assert set(body["shifts"][0].keys()) == {
        "id",
        "name",
        "shift_type",
        "start_time",
        "end_time",
        "crosses_midnight",
    }

    mismatch_slug = client.get(
        "/api/v1/attendance/portal/context?org=nonexistent-hotel",
        headers=term_headers,
    )
    assert mismatch_slug.status_code == 403

    platform_token = _login(
        client, settings.PLATFORM_ADMIN_EMAIL, settings.PLATFORM_ADMIN_PASSWORD
    )
    susp = client.patch(
        f"/api/v1/platform/organizations/{org_a['id']}/status",
        headers={"Authorization": f"Bearer {platform_token}"},
        json={"status": "suspended", "is_active": False},
    )
    assert susp.status_code == 200
    assert (
        client.get(
            f"/api/v1/attendance/portal/context?org={org_a['slug']}",
            headers=term_headers,
        ).status_code
        == 403
    )


def test_portal_auth_errors_lockout_shift_validation_and_cross_tenant_isolation(
    client: TestClient, db: Session
) -> None:
    org_a, org_b, token_a, token_b = _onboard_two_orgs(client, db)
    term_a = _register_terminal(client, token_a, "Alpha Reception", "ALPHA-TERM-1")
    term_b = _register_terminal(client, token_b, "Beta Reception", "BETA-TERM-1")
    hdr_a = {"X-Terminal-Token": term_a["terminal_token"]}
    hdr_b = {"X-Terminal-Token": term_b["terminal_token"]}
    shift_a1 = _create_shift(client, token_a, "Front Desk Morning", "06:00:00", "14:00:00")
    shift_a2 = _create_shift(client, token_a, "Housekeeping Afternoon", "14:00:00", "22:00:00")
    shift_a_inactive = _create_shift(client, token_a, "Closed Shift", "10:00:00", "18:00:00")
    client.patch(
        f"/api/v1/shifts/{shift_a_inactive['id']}",
        headers={"Authorization": f"Bearer {token_a}"},
        json={"is_active": False},
    )
    shift_b = _create_shift(client, token_b, "Hospital Ward", "08:00:00", "16:00:00")

    dept_res = client.post(
        "/api/v1/organizations/departments",
        headers={"Authorization": f"Bearer {token_a}"},
        json={"name": "Front Office", "code": "FO"},
    )
    assert dept_res.status_code == 201
    dept_id = dept_res.json()["id"]

    emp_res = client.post(
        "/api/v1/employees",
        headers={"Authorization": f"Bearer {token_a}"},
        json={
            "employee_code": "FO-201",
            "first_name": "Dawit",
            "last_name": "Tadesse",
            "phone_number": "+251911000201",
            "department_id": dept_id,
            "employment_start_date": "2026-01-01",
            "password": "FrontOffice!2026",
        },
    )
    assert emp_res.status_code == 201
    emp_id = emp_res.json()["id"]

    # Department-level assignment grants access to shift_a1
    dept_assign = client.post(
        "/api/v1/shifts/assignments",
        headers={"Authorization": f"Bearer {token_a}"},
        json={
            "shift_id": shift_a1["id"],
            "department_id": dept_id,
            "effective_from": "2026-01-01",
        },
    )
    assert dept_assign.status_code == 201

    # 1. Cross-tenant org slug fails (401 on Beta's terminal, 403 if Alpha terminal sends Beta slug)
    cross_org = client.post(
        "/api/v1/attendance/portal/check-in",
        headers=hdr_b,
        json={
            "organization_slug": org_b["slug"],
            "shift_id": shift_b["id"],
            "employee_code": "FO-201",
            "password": "FrontOffice!2026",
        },
    )
    assert cross_org.status_code == 401

    cross_org_mismatch = client.post(
        "/api/v1/attendance/portal/check-in",
        headers=hdr_a,
        json={
            "organization_slug": org_b["slug"],
            "shift_id": shift_b["id"],
            "employee_code": "FO-201",
            "password": "FrontOffice!2026",
        },
    )
    assert cross_org_mismatch.status_code == 403

    # 2. Cross-tenant shift_id fails (404)
    cross_shift = client.post(
        "/api/v1/attendance/portal/check-in",
        headers=hdr_a,
        json={
            "organization_slug": org_a["slug"],
            "shift_id": shift_b["id"],
            "employee_code": "FO-201",
            "password": "FrontOffice!2026",
        },
    )
    assert cross_shift.status_code == 404

    # 3. Unassigned shift in same org fails (403)
    unassigned = client.post(
        "/api/v1/attendance/portal/check-in",
        headers=hdr_a,
        json={
            "organization_slug": org_a["slug"],
            "shift_id": shift_a2["id"],
            "employee_code": "FO-201",
            "password": "FrontOffice!2026",
        },
    )
    assert unassigned.status_code == 403

    # 4. Inactive shift fails (403) even if assigned
    client.post(
        "/api/v1/shifts/assignments",
        headers={"Authorization": f"Bearer {token_a}"},
        json={
            "shift_id": shift_a_inactive["id"],
            "employee_id": emp_id,
            "effective_from": "2026-01-01",
        },
    )
    inactive_shift_res = client.post(
        "/api/v1/attendance/portal/check-in",
        headers=hdr_a,
        json={
            "organization_slug": org_a["slug"],
            "shift_id": shift_a_inactive["id"],
            "employee_code": "FO-201",
            "password": "FrontOffice!2026",
        },
    )
    assert inactive_shift_res.status_code == 403

    # 5. Valid department-assigned shift check-in works, duplicate check-in returns 409,
    #    mismatched shift check-out returns 403
    ok_ci = client.post(
        "/api/v1/attendance/portal/check-in",
        headers=hdr_a,
        json={
            "organization_slug": org_a["slug"],
            "shift_id": shift_a1["id"],
            "employee_code": "FO-201",
            "password": "FrontOffice!2026",
        },
    )
    assert ok_ci.status_code == 200, ok_ci.text

    dup_ci = client.post(
        "/api/v1/attendance/portal/check-in",
        headers=hdr_a,
        json={
            "organization_slug": org_a["slug"],
            "shift_id": shift_a1["id"],
            "employee_code": "FO-201",
            "password": "FrontOffice!2026",
        },
    )
    assert dup_ci.status_code == 409

    # Assign shift_a2 too so we verify check-out shift mismatch guard specifically
    client.post(
        "/api/v1/shifts/assignments",
        headers={"Authorization": f"Bearer {token_a}"},
        json={
            "shift_id": shift_a2["id"],
            "employee_id": emp_id,
            "effective_from": "2026-01-01",
        },
    )
    mismatch_co = client.post(
        "/api/v1/attendance/portal/check-out",
        headers=hdr_a,
        json={
            "organization_slug": org_a["slug"],
            "shift_id": shift_a2["id"],
            "employee_code": "FO-201",
            "password": "FrontOffice!2026",
        },
    )
    assert mismatch_co.status_code == 403

    ok_co = client.post(
        "/api/v1/attendance/portal/check-out",
        headers=hdr_a,
        json={
            "organization_slug": org_a["slug"],
            "shift_id": shift_a1["id"],
            "employee_code": "FO-201",
            "password": "FrontOffice!2026",
        },
    )
    assert ok_co.status_code == 200

    # 6. Inactive employee is rejected (403)
    client.patch(
        f"/api/v1/employees/{emp_id}",
        headers={"Authorization": f"Bearer {token_a}"},
        json={"employment_status": "suspended"},
    )
    suspended_emp_res = client.post(
        "/api/v1/attendance/portal/check-in",
        headers=hdr_a,
        json={
            "organization_slug": org_a["slug"],
            "shift_id": shift_a1["id"],
            "employee_code": "FO-201",
            "password": "FrontOffice!2026",
        },
    )
    assert suspended_emp_res.status_code in {401, 403}

    # Re-activate employee to test lockout and suspended organization
    client.patch(
        f"/api/v1/employees/{emp_id}",
        headers={"Authorization": f"Bearer {token_a}"},
        json={"employment_status": "active"},
    )
    rate_limiter.reset(f"password:{org_a['id']}:FO-201")
    for _ in range(settings.PIN_MAX_FAILED_ATTEMPTS):
        wrong = client.post(
            "/api/v1/attendance/portal/check-in",
            headers=hdr_a,
            json={
                "organization_slug": org_a["slug"],
                "shift_id": shift_a1["id"],
                "employee_code": "FO-201",
                "password": "WrongPassword!",
            },
        )
        assert wrong.status_code == 401

    locked = client.post(
        "/api/v1/attendance/portal/check-in",
        headers=hdr_a,
        json={
            "organization_slug": org_a["slug"],
            "shift_id": shift_a1["id"],
            "employee_code": "FO-201",
            "password": "FrontOffice!2026",
        },
    )
    assert locked.status_code == 429

    # Reset via admin password update, then suspend org -> 403
    client.patch(
        f"/api/v1/employees/{emp_id}",
        headers={"Authorization": f"Bearer {token_a}"},
        json={"new_password": "UnlockedPass!2026"},
    )
    platform_token = _login(
        client, settings.PLATFORM_ADMIN_EMAIL, settings.PLATFORM_ADMIN_PASSWORD
    )
    client.patch(
        f"/api/v1/platform/organizations/{org_a['id']}/status",
        headers={"Authorization": f"Bearer {platform_token}"},
        json={"status": "suspended", "is_active": False},
    )
    org_susp = client.post(
        "/api/v1/attendance/portal/check-in",
        headers=hdr_a,
        json={
            "organization_slug": org_a["slug"],
            "shift_id": shift_a1["id"],
            "employee_code": "FO-201",
            "password": "UnlockedPass!2026",
        },
    )
    assert org_susp.status_code == 403


def test_token_version_invalidates_existing_access_jwt_immediately(
    client: TestClient, db: Session
) -> None:
    _, _, token_a, _ = _onboard_two_orgs(client, db)

    # 1. Existing access token works before password change
    assert (
        client.get(
            "/api/v1/auth/me", headers={"Authorization": f"Bearer {token_a}"}
        ).status_code
        == 200
    )

    chg = client.post(
        "/api/v1/auth/change-password",
        headers={"Authorization": f"Bearer {token_a}"},
        json={
            "current_password": "AlphaPassword!2026",
            "new_password": "AlphaPassword!2027",
        },
    )
    assert chg.status_code == 204

    # Prior access token is immediately rejected due to token_version bump
    revoked = client.get(
        "/api/v1/auth/me", headers={"Authorization": f"Bearer {token_a}"}
    )
    assert revoked.status_code == 401
    assert "revoked" in revoked.json()["detail"].lower()

    new_token_a = _login(client, "admin@alpha.example.com", "AlphaPassword!2027")
    assert (
        client.get(
            "/api/v1/auth/me", headers={"Authorization": f"Bearer {new_token_a}"}
        ).status_code
        == 200
    )

    # 2. Deactivating org user bumps token_version
    hr_res = client.post(
        "/api/v1/organizations/users",
        headers={"Authorization": f"Bearer {new_token_a}"},
        json={
            "full_name": "HR Staff",
            "email": "hr@alpha.example.com",
            "password": "HrPassword!2026",
            "role_code": "hr_manager",
        },
    )
    assert hr_res.status_code == 201
    hr_token = _login(client, "hr@alpha.example.com", "HrPassword!2026")
    assert (
        client.get(
            "/api/v1/auth/me", headers={"Authorization": f"Bearer {hr_token}"}
        ).status_code
        == 200
    )

    client.patch(
        f"/api/v1/organizations/users/{hr_res.json()['id']}",
        headers={"Authorization": f"Bearer {new_token_a}"},
        json={"is_active": False},
    )
    hr_user = db.execute(
        select(User).where(User.email == "hr@alpha.example.com")
    ).scalar_one()
    assert hr_user.token_version == 2
    assert (
        client.get(
            "/api/v1/auth/me", headers={"Authorization": f"Bearer {hr_token}"}
        ).status_code
        == 401
    )

    # 3. Deactivating employee bumps linked user token_version
    emp_res = client.post(
        "/api/v1/employees",
        headers={"Authorization": f"Bearer {new_token_a}"},
        json={
            "employee_code": "EMP-TV",
            "first_name": "Token",
            "last_name": "Test",
            "email": "tokentest@alpha.example.com",
            "phone_number": "+251911000299",
            "employment_start_date": "2026-01-01",
            "password": "EmpPassword!2026",
            "create_user_account": True,
            "user_password": "EmpUserPass!2026",
        },
    )
    assert emp_res.status_code == 201
    emp_token = _login(client, "tokentest@alpha.example.com", "EmpUserPass!2026")
    client.patch(
        f"/api/v1/employees/{emp_res.json()['id']}",
        headers={"Authorization": f"Bearer {new_token_a}"},
        json={"employment_status": "inactive"},
    )
    linked = db.execute(
        select(User).where(User.email == "tokentest@alpha.example.com")
    ).scalar_one()
    assert linked.token_version == 2
    assert (
        client.get(
            "/api/v1/auth/me", headers={"Authorization": f"Bearer {emp_token}"}
        ).status_code
        == 401
    )


def test_null_password_employee_blocked_on_portal_until_admin_sets_password(
    client: TestClient, db: Session
) -> None:
    org_a, _, token_a, _ = _onboard_two_orgs(client, db)
    shift = _create_shift(client, token_a, "Day Reception")
    terminal = _register_terminal(client, token_a, "Reception Terminal", "REC-NULL-1")
    term_headers = {"X-Terminal-Token": terminal["terminal_token"]}

    # Legacy PIN-only employee has NULL password_hash initially
    emp_res = client.post(
        "/api/v1/employees",
        headers={"Authorization": f"Bearer {token_a}"},
        json={
            "employee_code": "LEG-01",
            "first_name": "Legacy",
            "last_name": "Staff",
            "phone_number": "+251911000888",
            "employment_start_date": "2026-01-01",
            "pin": "9876",
        },
    )
    assert emp_res.status_code == 201, emp_res.text
    assert emp_res.json()["has_portal_password"] is False
    emp_id = emp_res.json()["id"]

    assign = client.post(
        "/api/v1/shifts/assignments",
        headers={"Authorization": f"Bearer {token_a}"},
        json={
            "shift_id": shift["id"],
            "employee_id": emp_id,
            "effective_from": "2026-01-01",
        },
    )
    assert assign.status_code == 201

    # Blocked from portal check-in while password_hash is NULL
    blocked = client.post(
        "/api/v1/attendance/portal/check-in",
        headers=term_headers,
        json={
            "organization_slug": org_a["slug"],
            "shift_id": shift["id"],
            "employee_code": "LEG-01",
            "password": "AnyPassword!2026",
        },
    )
    assert blocked.status_code == 401

    # Admin sets attendance password
    set_pw = client.patch(
        f"/api/v1/employees/{emp_id}",
        headers={"Authorization": f"Bearer {token_a}"},
        json={"new_password": "SetByAdmin!2026"},
    )
    assert set_pw.status_code == 200
    assert set_pw.json()["has_portal_password"] is True

    # Portal check-in now succeeds
    ok = client.post(
        "/api/v1/attendance/portal/check-in",
        headers=term_headers,
        json={
            "organization_slug": org_a["slug"],
            "shift_id": shift["id"],
            "employee_code": "LEG-01",
            "password": "SetByAdmin!2026",
        },
    )
    assert ok.status_code == 200, ok.text


def test_portal_context_returns_distinct_organization_names_and_enforces_terminal_auth(
    client: TestClient, db: Session
) -> None:
    org_a, org_b, token_a, token_b = _onboard_two_orgs(client, db)
    term_a = _register_terminal(client, token_a, "Alpha Front", "ALPHA-CTX-1")
    term_b = _register_terminal(client, token_b, "Beta Front", "BETA-CTX-1")

    res_a = client.get(
        "/api/v1/attendance/portal/context",
        headers={"X-Terminal-Token": term_a["terminal_token"]},
    )
    assert res_a.status_code == 200, res_a.text
    payload_a = res_a.json()
    assert payload_a["organization_name"] == org_a["name"]
    assert payload_a["organization_slug"] == org_a["slug"]
    assert payload_a["organization_timezone"] == org_a["timezone"]
    assert payload_a["terminal_name"] == "Alpha Front"
    assert payload_a["server_time_utc"]

    res_b = client.get(
        "/api/v1/attendance/portal/context",
        headers={"X-Terminal-Token": term_b["terminal_token"]},
    )
    assert res_b.status_code == 200, res_b.text
    payload_b = res_b.json()
    assert payload_b["organization_name"] == org_b["name"]
    assert payload_b["organization_slug"] == org_b["slug"]
    assert payload_b["organization_name"] != payload_a["organization_name"]

    # Cross-org ?org= slug must be blocked with 403
    cross = client.get(
        f"/api/v1/attendance/portal/context?org={org_b['slug']}",
        headers={"X-Terminal-Token": term_a["terminal_token"]},
    )
    assert cross.status_code == 403

    # Missing or invalid terminal token must be rejected
    assert client.get("/api/v1/attendance/portal/context").status_code == 401
    assert (
        client.get(
            "/api/v1/attendance/portal/context",
            headers={"X-Terminal-Token": "ntk_invalid_token_123"},
        ).status_code
        == 401
    )

    # Revoking a terminal blocks subsequent portal context reads
    revoke_res = client.post(
        f"/api/v1/terminals/{term_a['id']}/revoke",
        headers={"Authorization": f"Bearer {token_a}"},
    )
    assert revoke_res.status_code == 200, revoke_res.text
    after_revoke = client.get(
        "/api/v1/attendance/portal/context",
        headers={"X-Terminal-Token": term_a["terminal_token"]},
    )
    assert after_revoke.status_code == 401
