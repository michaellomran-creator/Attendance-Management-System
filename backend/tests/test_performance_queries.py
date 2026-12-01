from datetime import date
from sqlalchemy import event
from sqlalchemy.orm import Session
from fastapi.testclient import TestClient

from app.core.security import hash_secret
from app.models.employee import Employee, EmployeeCredential
from app.models.organization import (
    Department,
    Location,
    Organization,
    OrganizationSettings,
    Position,
)
from app.models.user import User, UserRole
from app.services.rbac_service import ensure_platform_roles, initialize_organization_roles


def _count_queries(engine, fn):
    count = 0

    def _listener(conn, cursor, statement, parameters, context, executemany):
        nonlocal count
        count += 1

    event.listen(engine, "before_cursor_execute", _listener)
    try:
        res = fn()
    finally:
        event.remove(engine, "before_cursor_execute", _listener)
    return count, res


def test_batch_queries_stay_bounded_across_orgs_and_employees(
    client: TestClient, db: Session
):
    plat_role = ensure_platform_roles(db)
    plat_user = User(
        organization_id=None,
        email="perf-plat@ex.com",
        full_name="Perf Plat",
        password_hash=hash_secret("PerfPass!2026"),
        is_platform_admin=True,
        is_active=True,
    )
    db.add(plat_user)
    db.flush()
    db.add(UserRole(user_id=plat_user.id, role_id=plat_role.id))

    first_org_id = None
    for i in range(12):
        org = Organization(
            name=f"Hotel {i}",
            slug=f"perf-hotel-{i}",
            organization_type="hotel",
            contact_person="Manager",
            business_email=f"perf{i}@ex.com",
            phone_number="+251911000000",
            country="ET",
            timezone="Africa/Addis_Ababa",
            status="active",
        )
        db.add(org)
        db.flush()
        db.add(OrganizationSettings(organization_id=org.id))
        roles = initialize_organization_roles(db, org.id)
        if i == 0:
            first_org_id = org.id
            org_admin = User(
                organization_id=org.id,
                email="perf-org@ex.com",
                full_name="Perf Org Admin",
                password_hash=hash_secret("PerfPass!2026"),
                is_platform_admin=False,
                is_active=True,
            )
            db.add(org_admin)
            db.flush()
            db.add(UserRole(user_id=org_admin.id, role_id=roles["org_admin"].id))

            dept = Department(organization_id=org.id, name="Housekeeping")
            loc = Location(organization_id=org.id, name="Main Building")
            pos = Position(organization_id=org.id, title="Attendant")
            db.add_all([dept, loc, pos])
            db.flush()

            for j in range(25):
                emp = Employee(
                    organization_id=org.id,
                    employee_code=f"EMP-{j:03d}",
                    first_name="Worker",
                    last_name=str(j),
                    phone_number="+251911000000",
                    department_id=dept.id,
                    location_id=loc.id,
                    position_id=pos.id,
                    employment_start_date=date(2026, 1, 1),
                )
                db.add(emp)
                db.flush()
                db.add(
                    EmployeeCredential(
                        organization_id=org.id,
                        employee_id=emp.id,
                        pin_hash="placeholder",
                        password_hash=hash_secret("EmpPass!2026") if j == 0 else None,
                    )
                )
        else:
            db.add(
                Employee(
                    organization_id=org.id,
                    employee_code="EMP-001",
                    first_name="Single",
                    last_name="Staff",
                    phone_number="+251911000000",
                    employment_start_date=date(2026, 1, 1),
                )
            )
    db.commit()

    engine = db.get_bind()

    plat_tok = client.post(
        "/api/v1/auth/login",
        json={"email": "perf-plat@ex.com", "password": "PerfPass!2026"},
    ).json()["access_token"]
    plat_hdr = {"Authorization": f"Bearer {plat_tok}"}

    q_orgs, r_orgs = _count_queries(
        engine, lambda: client.get("/api/v1/platform/organizations", headers=plat_hdr)
    )
    assert r_orgs.status_code == 200
    orgs_data = r_orgs.json()
    assert len(orgs_data) == 12
    org0_entry = next(o for o in orgs_data if o["id"] == str(first_org_id))
    assert org0_entry["active_employees_count"] == 25
    assert q_orgs <= 9

    q_analytics, r_analytics = _count_queries(
        engine, lambda: client.get("/api/v1/platform/analytics", headers=plat_hdr)
    )
    assert r_analytics.status_code == 200
    assert r_analytics.json()["total_organizations"] == 12
    assert r_analytics.json()["total_active_employees"] == 36
    assert q_analytics <= 10

    org_tok = client.post(
        "/api/v1/auth/login",
        json={"email": "perf-org@ex.com", "password": "PerfPass!2026"},
    ).json()["access_token"]
    org_hdr = {"Authorization": f"Bearer {org_tok}"}

    q_emps, r_emps = _count_queries(
        engine, lambda: client.get("/api/v1/employees?page_size=50", headers=org_hdr)
    )
    assert r_emps.status_code == 200
    emp_data = r_emps.json()
    assert emp_data["total"] == 25
    emp0 = next(item for item in emp_data["items"] if item["employee_code"] == "EMP-000")
    assert emp0["department_name"] == "Housekeeping"
    assert emp0["location_name"] == "Main Building"
    assert emp0["position_title"] == "Attendant"
    assert emp0["has_portal_password"] is True
    assert q_emps <= 14

    q_dash, r_dash = _count_queries(
        engine, lambda: client.get("/api/v1/attendance/dashboard", headers=org_hdr)
    )
    assert r_dash.status_code == 200
    assert r_dash.json()["total_active_employees"] == 25
    assert q_dash <= 15
