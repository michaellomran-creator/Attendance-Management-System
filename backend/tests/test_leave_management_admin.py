import uuid

from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.employee import Employee
from app.models.platform import AuditLog
from app.models.requests import LeaveRequest
from tests.test_auth_and_tenancy import _login, _onboard_two_orgs


def test_org_admin_leave_creation_isolation_validation_and_approval_flow(
    client: TestClient, db: Session
) -> None:
    org_a, _, token_a, token_b = _onboard_two_orgs(client, db)
    headers_a = {"Authorization": f"Bearer {token_a}"}
    headers_b = {"Authorization": f"Bearer {token_b}"}

    dept_res = client.post(
        "/api/v1/organizations/departments",
        headers=headers_a,
        json={"name": "Operations", "code": "OPS"},
    )
    assert dept_res.status_code == 201
    dept_id = dept_res.json()["id"]

    # Active employee in Org A + inactive employee in Org A + employee in Org B
    emp_a = client.post(
        "/api/v1/employees",
        headers=headers_a,
        json={
            "employee_code": "LV-A1",
            "first_name": "Aster",
            "last_name": "Bekele",
            "phone_number": "+251911550001",
            "department_id": dept_id,
            "employment_start_date": "2026-01-01",
            "pin": "1111",
        },
    ).json()
    emp_inactive = client.post(
        "/api/v1/employees",
        headers=headers_a,
        json={
            "employee_code": "LV-INACT",
            "first_name": "Dawit",
            "last_name": "Former",
            "phone_number": "+251911550002",
            "department_id": dept_id,
            "employment_start_date": "2026-01-01",
            "pin": "2222",
        },
    ).json()
    inact_obj = db.get(Employee, uuid.UUID(emp_inactive["id"]))
    assert inact_obj is not None
    inact_obj.employment_status = "inactive"
    db.commit()

    emp_b = client.post(
        "/api/v1/employees",
        headers=headers_b,
        json={
            "employee_code": "LV-B1",
            "first_name": "Selam",
            "last_name": "Beta",
            "phone_number": "+251911550003",
            "employment_start_date": "2026-01-01",
            "pin": "3333",
        },
    ).json()

    # Employee selector API returns ONLY Org A active employees
    emp_list_res = client.get(
        "/api/v1/employees?employment_status=active&page_size=200",
        headers=headers_a,
    )
    assert emp_list_res.status_code == 200
    listed_ids = {item["id"] for item in emp_list_res.json()["items"]}
    assert emp_a["id"] in listed_ids
    assert emp_inactive["id"] not in listed_ids
    assert emp_b["id"] not in listed_ids

    lt_a = client.get("/api/v1/leave/types", headers=headers_a).json()[0]["id"]
    lt_b = client.get("/api/v1/leave/types", headers=headers_b).json()[0]["id"]

    # 1. Missing employee_id when admin has no linked Employee -> 422 (never "No employee profile linked...")
    missing_emp = client.post(
        "/api/v1/leave/requests",
        headers=headers_a,
        json={
            "leave_type_id": lt_a,
            "start_date": "2026-07-10",
            "end_date": "2026-07-12",
            "reason": "Annual family travel",
        },
    )
    assert missing_emp.status_code == 422
    assert "no employee profile linked" not in missing_emp.text.lower()

    # 2. Cross-organization employee_id -> 404
    cross_emp = client.post(
        "/api/v1/leave/requests",
        headers=headers_a,
        json={
            "employee_id": emp_b["id"],
            "leave_type_id": lt_a,
            "start_date": "2026-07-10",
            "end_date": "2026-07-12",
            "reason": "Cross tenant attempt",
        },
    )
    assert cross_emp.status_code == 404

    # 3. Cross-organization leave_type_id -> 404
    cross_lt = client.post(
        "/api/v1/leave/requests",
        headers=headers_a,
        json={
            "employee_id": emp_a["id"],
            "leave_type_id": lt_b,
            "start_date": "2026-07-10",
            "end_date": "2026-07-12",
            "reason": "Cross tenant type",
        },
    )
    assert cross_lt.status_code == 404

    # 4. Inactive employee -> 403
    inactive_req = client.post(
        "/api/v1/leave/requests",
        headers=headers_a,
        json={
            "employee_id": emp_inactive["id"],
            "leave_type_id": lt_a,
            "start_date": "2026-07-10",
            "end_date": "2026-07-12",
            "reason": "Inactive employee attempt",
        },
    )
    assert inactive_req.status_code == 403

    # 5. End date earlier than start date & blank reason -> 422
    bad_dates = client.post(
        "/api/v1/leave/requests",
        headers=headers_a,
        json={
            "employee_id": emp_a["id"],
            "leave_type_id": lt_a,
            "start_date": "2026-07-15",
            "end_date": "2026-07-12",
            "reason": "Invalid date order",
        },
    )
    assert bad_dates.status_code == 422

    blank_reason = client.post(
        "/api/v1/leave/requests",
        headers=headers_a,
        json={
            "employee_id": emp_a["id"],
            "leave_type_id": lt_a,
            "start_date": "2026-07-12",
            "end_date": "2026-07-15",
            "reason": "   ",
        },
    )
    assert blank_reason.status_code == 422

    # 6. Org Admin creates pending leave record for selected employee (audit actor recorded)
    created_res = client.post(
        "/api/v1/leave/requests",
        headers=headers_a,
        json={
            "employee_id": emp_a["id"],
            "leave_type_id": lt_a,
            "start_date": "2026-07-10",
            "end_date": "2026-07-12",
            "reason": "Scheduled medical checkup",
        },
    )
    assert created_res.status_code == 201, created_res.text
    created = created_res.json()
    assert created["employee_id"] == emp_a["id"]
    assert created["employee_name"] == "Aster Bekele"
    assert created["employee_code"] == "LV-A1"
    assert created["department_name"] == "Operations"
    assert created["status"] == "pending"  # Must follow approval workflow, never auto-approved

    create_audit = db.execute(
        select(AuditLog).where(
            AuditLog.action == "leave.created",
            AuditLog.entity_id == created["id"],
        )
    ).scalar_one_or_none()
    assert create_audit is not None
    assert create_audit.actor_email == "admin@alpha.example.com"
    assert create_audit.metadata_json["employee_id"] == emp_a["id"]

    # Appears in management table
    table_res = client.get("/api/v1/leave/requests", headers=headers_a)
    assert table_res.status_code == 200
    assert any(r["id"] == created["id"] and r["status"] == "pending" for r in table_res.json())

    # Org B cannot review Org A's leave request
    assert (
        client.patch(
            f"/api/v1/leave/requests/{created['id']}/review",
            headers=headers_b,
            json={"status": "approved"},
        ).status_code
        == 404
    )

    # Org Admin approves pending leave request through existing approval workflow
    approve_res = client.patch(
        f"/api/v1/leave/requests/{created['id']}/review",
        headers=headers_a,
        json={"status": "approved", "reviewer_comment": "Covered by shift swap"},
    )
    assert approve_res.status_code == 200
    assert approve_res.json()["status"] == "approved"


def test_leave_creation_permissions_and_department_scoping(
    client: TestClient, db: Session
) -> None:
    _, _, token_a, _ = _onboard_two_orgs(client, db)
    headers_a = {"Authorization": f"Bearer {token_a}"}

    d1 = client.post(
        "/api/v1/organizations/departments",
        headers=headers_a,
        json={"name": "Front Desk", "code": "FD"},
    ).json()["id"]
    d2 = client.post(
        "/api/v1/organizations/departments",
        headers=headers_a,
        json={"name": "Kitchen", "code": "KIT"},
    ).json()["id"]

    # Department Manager for d1, HR Manager, and two Employees (one in d1 with account, one in d2 PIN-only)
    assert (
        client.post(
            "/api/v1/organizations/users",
            headers=headers_a,
            json={
                "full_name": "FD Manager",
                "email": "fdmgr.lv@alpha.example.com",
                "password": "ManagerPass!2026",
                "role_code": "department_manager",
                "assigned_department_ids": [d1],
            },
        ).status_code
        == 201
    )
    dm_token = _login(client, "fdmgr.lv@alpha.example.com", "ManagerPass!2026")

    assert (
        client.post(
            "/api/v1/organizations/users",
            headers=headers_a,
            json={
                "full_name": "HR Lead",
                "email": "hr.lv@alpha.example.com",
                "password": "HrPass!2026",
                "role_code": "hr_manager",
            },
        ).status_code
        == 201
    )
    hr_token = _login(client, "hr.lv@alpha.example.com", "HrPass!2026")

    emp_d1 = client.post(
        "/api/v1/employees",
        headers=headers_a,
        json={
            "employee_code": "FD-01",
            "first_name": "Sara",
            "last_name": "Alemu",
            "email": "sara.lv@alpha.example.com",
            "phone_number": "+251911550010",
            "department_id": d1,
            "employment_start_date": "2026-01-01",
            "pin": "4444",
            "create_user_account": True,
            "user_password": "WorkerPass!2026",
        },
    ).json()
    emp_token = _login(client, "sara.lv@alpha.example.com", "WorkerPass!2026")

    emp_d2 = client.post(
        "/api/v1/employees",
        headers=headers_a,
        json={
            "employee_code": "KIT-01",
            "first_name": "Kiros",
            "last_name": "Girma",
            "phone_number": "+251911550011",
            "department_id": d2,
            "employment_start_date": "2026-01-01",
            "pin": "5555",
        },
    ).json()

    lt_a = client.get("/api/v1/leave/types", headers=headers_a).json()[0]["id"]

    # 1. Ordinary employee CANNOT submit leave for another employee -> 403
    emp_for_other = client.post(
        "/api/v1/leave/requests",
        headers={"Authorization": f"Bearer {emp_token}"},
        json={
            "employee_id": emp_d2["id"],
            "leave_type_id": lt_a,
            "start_date": "2026-08-01",
            "end_date": "2026-08-02",
            "reason": "Unauthorized submission",
        },
    )
    assert emp_for_other.status_code == 403

    # Ordinary employee CAN still submit self leave
    emp_self = client.post(
        "/api/v1/leave/requests",
        headers={"Authorization": f"Bearer {emp_token}"},
        json={
            "leave_type_id": lt_a,
            "start_date": "2026-08-01",
            "end_date": "2026-08-02",
            "reason": "Personal rest day",
        },
    )
    assert emp_self.status_code == 201

    # 2. Department manager CANNOT create leave for employee outside their department -> 403
    dm_out_dept = client.post(
        "/api/v1/leave/requests",
        headers={"Authorization": f"Bearer {dm_token}"},
        json={
            "employee_id": emp_d2["id"],
            "leave_type_id": lt_a,
            "start_date": "2026-08-05",
            "end_date": "2026-08-06",
            "reason": "Out of department leave",
        },
    )
    assert dm_out_dept.status_code == 403

    # Department manager CAN create leave for permitted department employee -> 201 pending
    dm_in_dept = client.post(
        "/api/v1/leave/requests",
        headers={"Authorization": f"Bearer {dm_token}"},
        json={
            "employee_id": emp_d1["id"],
            "leave_type_id": lt_a,
            "start_date": "2026-08-05",
            "end_date": "2026-08-06",
            "reason": "Department planned leave",
        },
    )
    assert dm_in_dept.status_code == 201
    assert dm_in_dept.json()["status"] == "pending"

    # 3. HR Manager (leave:approve + leave:view_all) CAN create leave for any org employee -> 201 pending
    hr_create = client.post(
        "/api/v1/leave/requests",
        headers={"Authorization": f"Bearer {hr_token}"},
        json={
            "employee_id": emp_d2["id"],
            "leave_type_id": lt_a,
            "start_date": "2026-08-10",
            "end_date": "2026-08-11",
            "reason": "HR recorded sick leave",
        },
    )
    assert hr_create.status_code == 201
    assert hr_create.json()["employee_id"] == emp_d2["id"]
    assert hr_create.json()["status"] == "pending"

    persisted_count = (
        db.execute(select(LeaveRequest).where(LeaveRequest.employee_id == uuid.UUID(emp_d2["id"])))
        .scalars()
        .all()
    )
    assert len(persisted_count) == 1
