import io
import uuid

from fastapi.testclient import TestClient
from openpyxl import load_workbook
import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.exceptions import ForbiddenError
from app.models.employee import Employee, EmployeeCredential
from app.models.organization import Organization
from app.models.user import User
from app.services.attendance_service import (
    end_employee_break,
    start_employee_break,
)


def _login_full(client: TestClient, email: str, password: str) -> dict:
    res = client.post(
        "/api/v1/auth/login", json={"email": email, "password": password}
    )
    assert res.status_code == 200, res.text
    return res.json()


def _setup_org_and_admin(client: TestClient) -> tuple[dict, dict, str, str]:
    platform_login = _login_full(
        client, settings.PLATFORM_ADMIN_EMAIL, settings.PLATFORM_ADMIN_PASSWORD
    )
    platform_token = platform_login["access_token"]

    org_res = client.post(
        "/api/v1/platform/organizations",
        headers={"Authorization": f"Bearer {platform_token}"},
        json={
            "name": "Security Hotel",
            "organization_type": "hotel",
            "contact_person": "Admin",
            "business_email": "sec@hotel.example.com",
            "phone_number": "+251911223344",
            "country": "Ethiopia",
            "timezone": "Africa/Addis_Ababa",
            "admin_full_name": "Sec Admin",
            "admin_email": "admin@sec.example.com",
            "admin_password": "SecAdminPass!2026",
        },
    )
    assert org_res.status_code == 201, org_res.text
    admin_login = _login_full(client, "admin@sec.example.com", "SecAdminPass!2026")
    return org_res.json(), admin_login, platform_token, admin_login["access_token"]


def test_refresh_token_blocked_when_org_suspended_and_reuse_revokes_all(
    client: TestClient, db: Session
) -> None:
    org, admin_login, platform_token, _ = _setup_org_and_admin(client)
    second_login = _login_full(client, "admin@sec.example.com", "SecAdminPass!2026")

    # Normal rotation works once
    rot = client.post(
        "/api/v1/auth/refresh",
        json={"refresh_token": admin_login["refresh_token"]},
    )
    assert rot.status_code == 200
    rotated_refresh = rot.json()["refresh_token"]

    # Presenting the already-rotated refresh token triggers reuse detection, revoking other active tokens too
    reused = client.post(
        "/api/v1/auth/refresh",
        json={"refresh_token": admin_login["refresh_token"]},
    )
    assert reused.status_code == 401
    assert (
        client.post(
            "/api/v1/auth/refresh",
            json={"refresh_token": second_login["refresh_token"]},
        ).status_code
        == 401
    )
    assert (
        client.post(
            "/api/v1/auth/refresh",
            json={"refresh_token": rotated_refresh},
        ).status_code
        == 401
    )

    # Suspending org via API immediately revokes existing refresh tokens -> 401
    fresh_login = _login_full(client, "admin@sec.example.com", "SecAdminPass!2026")
    susp = client.patch(
        f"/api/v1/platform/organizations/{org['id']}/status",
        headers={"Authorization": f"Bearer {platform_token}"},
        json={"status": "suspended", "reason": "Audit test"},
    )
    assert susp.status_code == 200

    revoked_on_suspend = client.post(
        "/api/v1/auth/refresh",
        json={"refresh_token": fresh_login["refresh_token"]},
    )
    assert revoked_on_suspend.status_code == 401

    # Reactivating org does not un-revoke already-revoked tokens, and unrevoked token on a suspended org still fails 403
    react = client.patch(
        f"/api/v1/platform/organizations/{org['id']}/status",
        headers={"Authorization": f"Bearer {platform_token}"},
        json={"status": "active", "reason": "Restored"},
    )
    assert react.status_code == 200
    assert (
        client.post(
            "/api/v1/auth/refresh",
            json={"refresh_token": fresh_login["refresh_token"]},
        ).status_code
        == 401
    )

    active_login = _login_full(client, "admin@sec.example.com", "SecAdminPass!2026")
    org_obj = db.get(Organization, uuid.UUID(org["id"]))
    org_obj.status = "suspended"
    db.commit()
    defense_refresh = client.post(
        "/api/v1/auth/refresh",
        json={"refresh_token": active_login["refresh_token"]},
    )
    assert defense_refresh.status_code == 403


def test_logout_password_change_user_and_employee_deactivation_revoke_tokens(
    client: TestClient, db: Session
) -> None:
    _, _, _, admin_token = _setup_org_and_admin(client)

    # 1. Logout with refresh_token revokes it
    s1 = _login_full(client, "admin@sec.example.com", "SecAdminPass!2026")
    out_res = client.post(
        "/api/v1/auth/logout",
        json={"refresh_token": s1["refresh_token"]},
    )
    assert out_res.status_code == 204
    assert (
        client.post(
            "/api/v1/auth/refresh", json={"refresh_token": s1["refresh_token"]}
        ).status_code
        == 401
    )

    # 2. Password change revokes all existing refresh tokens for user
    s2 = _login_full(client, "admin@sec.example.com", "SecAdminPass!2026")
    s3 = _login_full(client, "admin@sec.example.com", "SecAdminPass!2026")
    chg = client.post(
        "/api/v1/auth/change-password",
        headers={"Authorization": f"Bearer {s2['access_token']}"},
        json={
            "current_password": "SecAdminPass!2026",
            "new_password": "SecAdminPass!2027New",
        },
    )
    assert chg.status_code == 204
    assert (
        client.post(
            "/api/v1/auth/refresh", json={"refresh_token": s3["refresh_token"]}
        ).status_code
        == 401
    )
    admin_token = _login_full(client, "admin@sec.example.com", "SecAdminPass!2027New")[
        "access_token"
    ]

    # 3. Create employee with auto-generated password -> never predictable PIN+"Noram!2026"
    emp_auto = client.post(
        "/api/v1/employees",
        headers={"Authorization": f"Bearer {admin_token}"},
        json={
            "employee_code": "AUTO-01",
            "first_name": "Auto",
            "last_name": "User",
            "email": "auto-emp@sec.example.com",
            "phone_number": "+251911000010",
            "employment_start_date": "2026-01-01",
            "pin": "4321",
            "create_user_account": True,
        },
    )
    assert emp_auto.status_code == 201
    bad_predict = client.post(
        "/api/v1/auth/login",
        json={"email": "auto-emp@sec.example.com", "password": "4321Noram!2026"},
    )
    assert bad_predict.status_code == 401
    auto_user = db.execute(
        select(User).where(User.email == "auto-emp@sec.example.com")
    ).scalar_one()
    assert auto_user.must_change_password is True

    # 4. Deactivating an org user revokes refresh tokens
    hr_res = client.post(
        "/api/v1/organizations/users",
        headers={"Authorization": f"Bearer {admin_token}"},
        json={
            "full_name": "HR Staff",
            "email": "hr@sec.example.com",
            "password": "HrPassword!2026",
            "role_code": "hr_manager",
        },
    )
    assert hr_res.status_code == 201
    hr_login = _login_full(client, "hr@sec.example.com", "HrPassword!2026")
    deact_user = client.patch(
        f"/api/v1/organizations/users/{hr_res.json()['id']}",
        headers={"Authorization": f"Bearer {admin_token}"},
        json={"is_active": False},
    )
    assert deact_user.status_code == 200
    assert (
        client.post(
            "/api/v1/auth/refresh", json={"refresh_token": hr_login["refresh_token"]}
        ).status_code
        == 401
    )

    # 5. Deactivating an employee disables credential, linked User, and revokes refresh tokens
    emp_res = client.post(
        "/api/v1/employees",
        headers={"Authorization": f"Bearer {admin_token}"},
        json={
            "employee_code": "EMP-DEACT",
            "first_name": "Deact",
            "last_name": "Worker",
            "email": "worker@sec.example.com",
            "phone_number": "+251911000011",
            "employment_start_date": "2026-01-01",
            "pin": "2222",
            "create_user_account": True,
            "user_password": "WorkerPass!2026",
        },
    )
    assert emp_res.status_code == 201
    worker_login = _login_full(client, "worker@sec.example.com", "WorkerPass!2026")
    term = client.patch(
        f"/api/v1/employees/{emp_res.json()['id']}",
        headers={"Authorization": f"Bearer {admin_token}"},
        json={"employment_status": "terminated"},
    )
    assert term.status_code == 200
    assert (
        client.post(
            "/api/v1/auth/refresh",
            json={"refresh_token": worker_login["refresh_token"]},
        ).status_code
        == 401
    )
    cred = db.execute(
        select(EmployeeCredential).where(
            EmployeeCredential.employee_id == uuid.UUID(emp_res.json()["id"])
        )
    ).scalar_one()
    assert cred.is_active is False


def test_inactive_employee_blocked_on_checkout_breaks_leave_and_corrections(
    client: TestClient, db: Session
) -> None:
    org, _, _, admin_token = _setup_org_and_admin(client)
    term_res = client.post(
        "/api/v1/terminals",
        headers={"Authorization": f"Bearer {admin_token}"},
        json={"name": "Break Test PC", "device_identifier": "BRK-TERM-01"},
    )
    assert term_res.status_code == 201
    term_headers = {"X-Terminal-Token": term_res.json()["terminal_token"]}

    emp_res = client.post(
        "/api/v1/employees",
        headers={"Authorization": f"Bearer {admin_token}"},
        json={
            "employee_code": "EMP-STAT",
            "first_name": "Stat",
            "last_name": "Tester",
            "email": "stat@sec.example.com",
            "phone_number": "+251911000012",
            "employment_start_date": "2026-01-01",
            "pin": "3333",
            "create_user_account": True,
            "user_password": "StatPassword!2026",
        },
    )
    assert emp_res.status_code == 201
    emp_id = uuid.UUID(emp_res.json()["id"])
    worker_token = _login_full(client, "stat@sec.example.com", "StatPassword!2026")[
        "access_token"
    ]

    # Active employee checks in on registered terminal
    ci = client.post(
        "/api/v1/terminals/kiosk/check-in",
        headers=term_headers,
        json={"employee_code": "EMP-STAT", "pin": "3333"},
    )
    assert ci.status_code == 200

    # Flip employment_status to suspended (keeping User.is_active & credential.is_active to isolate status guards)
    emp_obj = db.get(Employee, emp_id)
    emp_obj.employment_status = "suspended"
    db.commit()

    with pytest.raises(ForbiddenError):
        start_employee_break(
            db, organization_id=uuid.UUID(org["id"]), employee=emp_obj
        )
    with pytest.raises(ForbiddenError):
        end_employee_break(
            db, organization_id=uuid.UUID(org["id"]), employee=emp_obj
        )
    assert (
        client.post(
            "/api/v1/terminals/kiosk/check-out",
            headers=term_headers,
            json={"employee_code": "EMP-STAT", "pin": "3333"},
        ).status_code
        == 403
    )

    lt_res = client.get(
        "/api/v1/leave/types", headers={"Authorization": f"Bearer {worker_token}"}
    )
    assert lt_res.status_code == 200
    assert (
        client.post(
            "/api/v1/leave/requests",
            headers={"Authorization": f"Bearer {worker_token}"},
            json={
                "leave_type_id": lt_res.json()[0]["id"],
                "start_date": "2026-02-10",
                "end_date": "2026-02-11",
                "reason": "Blocked test",
            },
        ).status_code
        == 403
    )
    assert (
        client.post(
            "/api/v1/corrections",
            headers={"Authorization": f"Bearer {worker_token}"},
            json={
                "target_date": "2026-02-10",
                "correction_type": "missed_check_out",
                "reason": "Blocked test",
            },
        ).status_code
        == 403
    )


def test_self_approval_blocked_for_leave_and_corrections(
    client: TestClient, db: Session
) -> None:
    org, admin_login, _, admin_token = _setup_org_and_admin(client)

    # Link an Employee record to the org_admin user so admin can submit requests
    admin_emp = client.post(
        "/api/v1/employees",
        headers={"Authorization": f"Bearer {admin_token}"},
        json={
            "employee_code": "ADM-01",
            "first_name": "Sec",
            "last_name": "Admin",
            "phone_number": "+251911000099",
            "employment_start_date": "2026-01-01",
            "pin": "5555",
        },
    )
    assert admin_emp.status_code == 201
    emp_obj = db.get(Employee, uuid.UUID(admin_emp.json()["id"]))
    emp_obj.user_id = uuid.UUID(admin_login["user"]["id"])
    db.commit()

    lt_id = client.get(
        "/api/v1/leave/types", headers={"Authorization": f"Bearer {admin_token}"}
    ).json()[0]["id"]

    lv_req = client.post(
        "/api/v1/leave/requests",
        headers={"Authorization": f"Bearer {admin_token}"},
        json={
            "leave_type_id": lt_id,
            "start_date": "2026-03-01",
            "end_date": "2026-03-02",
            "reason": "Self leave test",
        },
    )
    assert lv_req.status_code == 201

    self_lv_rev = client.patch(
        f"/api/v1/leave/requests/{lv_req.json()['id']}/review",
        headers={"Authorization": f"Bearer {admin_token}"},
        json={"status": "approved"},
    )
    assert self_lv_rev.status_code == 403

    corr_req = client.post(
        "/api/v1/corrections",
        headers={"Authorization": f"Bearer {admin_token}"},
        json={
            "target_date": "2026-03-01",
            "correction_type": "missed_check_in",
            "requested_check_in_at": "2026-03-01T08:00:00Z",
            "reason": "Self correction test",
        },
    )
    assert corr_req.status_code == 201

    self_corr_rev = client.patch(
        f"/api/v1/corrections/{corr_req.json()['id']}/review",
        headers={"Authorization": f"Bearer {admin_token}"},
        json={"status": "approved"},
    )
    assert self_corr_rev.status_code == 403


def test_department_and_shift_assignment_scoping(client: TestClient) -> None:
    _, _, _, admin_token = _setup_org_and_admin(client)

    d1 = client.post(
        "/api/v1/organizations/departments",
        headers={"Authorization": f"Bearer {admin_token}"},
        json={"name": "Front Office"},
    ).json()
    d2 = client.post(
        "/api/v1/organizations/departments",
        headers={"Authorization": f"Bearer {admin_token}"},
        json={"name": "Kitchen"},
    ).json()

    shift = client.post(
        "/api/v1/shifts",
        headers={"Authorization": f"Bearer {admin_token}"},
        json={
            "name": "Day Shift",
            "shift_type": "morning",
            "start_time": "08:00",
            "end_time": "16:00",
            "expected_work_minutes": 480,
        },
    ).json()

    # Assign shift to Kitchen (d2) and Front Office (d1)
    assert (
        client.post(
            "/api/v1/shifts/assignments",
            headers={"Authorization": f"Bearer {admin_token}"},
            json={
                "shift_id": shift["id"],
                "department_id": d1["id"],
                "effective_from": "2026-01-01",
            },
        ).status_code
        == 201
    )
    assert (
        client.post(
            "/api/v1/shifts/assignments",
            headers={"Authorization": f"Bearer {admin_token}"},
            json={
                "shift_id": shift["id"],
                "department_id": d2["id"],
                "effective_from": "2026-01-01",
            },
        ).status_code
        == 201
    )

    # Unlinked employee user must NOT list departments or leak org shift assignments
    unlinked_user = client.post(
        "/api/v1/organizations/users",
        headers={"Authorization": f"Bearer {admin_token}"},
        json={
            "full_name": "Unlinked Emp",
            "email": "unlinked@sec.example.com",
            "password": "EmpPassword!2026",
            "role_code": "employee",
        },
    )
    assert unlinked_user.status_code == 201
    unlinked_token = _login_full(client, "unlinked@sec.example.com", "EmpPassword!2026")[
        "access_token"
    ]
    assert (
        client.get(
            "/api/v1/organizations/departments",
            headers={"Authorization": f"Bearer {unlinked_token}"},
        ).status_code
        == 403
    )
    unlinked_assigns = client.get(
        "/api/v1/shifts/assignments",
        headers={"Authorization": f"Bearer {unlinked_token}"},
    )
    assert unlinked_assigns.status_code == 200
    assert unlinked_assigns.json() == []

    # Department manager assigned to Front Office (d1) only sees d1 shift assignment
    mgr = client.post(
        "/api/v1/organizations/users",
        headers={"Authorization": f"Bearer {admin_token}"},
        json={
            "full_name": "FO Supervisor",
            "email": "fo-sup@sec.example.com",
            "password": "SupPassword!2026",
            "role_code": "department_manager",
            "assigned_department_ids": [d1["id"]],
        },
    )
    assert mgr.status_code == 201
    mgr_token = _login_full(client, "fo-sup@sec.example.com", "SupPassword!2026")[
        "access_token"
    ]
    mgr_assigns = client.get(
        "/api/v1/shifts/assignments",
        headers={"Authorization": f"Bearer {mgr_token}"},
    )
    assert mgr_assigns.status_code == 200
    assert len(mgr_assigns.json()) == 1
    assert mgr_assigns.json()[0]["department_id"] == d1["id"]


def test_csv_and_xlsx_exports_neutralize_formula_injection() -> None:
    from app.services.report_service import export_rows_to_csv, export_rows_to_excel

    rows = [
        {
            "employee_code": "=CMD|' /C calc'!A0",
            "employee_name": "+SUM(1,2)",
            "department": "-1+1",
            "notes": "@HYPERLINK(\"http://evil\")",
            "net_hours": 8.0,
        }
    ]

    csv_text = export_rows_to_csv(rows).decode("utf-8-sig")
    assert "'=CMD|' /C calc'!A0" in csv_text
    assert "'+SUM(1,2)" in csv_text
    assert "'-1+1" in csv_text
    assert "'@HYPERLINK" in csv_text

    xlsx_bytes = export_rows_to_excel(rows)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws = wb.active
    exported_row = [cell.value for cell in ws[2]]
    assert exported_row[0].startswith("'=")
    assert exported_row[1].startswith("'+")
    assert exported_row[2].startswith("'-")
    assert exported_row[3].startswith("'@")
    assert exported_row[4] == 8.0
