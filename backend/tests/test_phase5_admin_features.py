from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import settings
from app.models.user import User
from tests.test_auth_and_tenancy import _login, _onboard_two_orgs


def test_org_admin_structure_holidays_terminals_users_audit_and_tenant_isolation(
    client: TestClient, db: Session
) -> None:
    org_a, org_b, token_a, token_b = _onboard_two_orgs(client, db)

    # 1. Profile & timezone validation
    bad_tz = client.patch(
        "/api/v1/organizations/profile",
        headers={"Authorization": f"Bearer {token_a}"},
        json={"timezone": "Invalid/ZoneName"},
    )
    assert bad_tz.status_code == 422

    upd_prof = client.patch(
        "/api/v1/organizations/profile",
        headers={"Authorization": f"Bearer {token_a}"},
        json={
            "name": "Alpha Grand Hotel",
            "timezone": "UTC",
            "contact_person": "Alice Updated",
        },
    )
    assert upd_prof.status_code == 200, upd_prof.text
    assert upd_prof.json()["name"] == "Alpha Grand Hotel"
    assert upd_prof.json()["timezone"] == "UTC"
    assert upd_prof.json()["slug"] == org_a["slug"]

    # 2. Departments, Locations, Positions CRUD + cross-tenant protection
    dept_a = client.post(
        "/api/v1/organizations/departments",
        headers={"Authorization": f"Bearer {token_a}"},
        json={"name": "Front Desk", "code": "FD"},
    )
    assert dept_a.status_code == 201
    dept_b = client.post(
        "/api/v1/organizations/departments",
        headers={"Authorization": f"Bearer {token_b}"},
        json={"name": "Nursing", "code": "NUR"},
    )
    assert dept_b.status_code == 201

    loc_a = client.post(
        "/api/v1/organizations/locations",
        headers={"Authorization": f"Bearer {token_a}"},
        json={"name": "Main Building", "code": "MB", "timezone": "Africa/Addis_Ababa"},
    )
    assert loc_a.status_code == 201
    loc_b = client.post(
        "/api/v1/organizations/locations",
        headers={"Authorization": f"Bearer {token_b}"},
        json={"name": "West Wing", "code": "WW"},
    )
    assert loc_b.status_code == 201

    pos_a = client.post(
        "/api/v1/organizations/positions",
        headers={"Authorization": f"Bearer {token_a}"},
        json={"title": "Concierge", "department_id": dept_a.json()["id"]},
    )
    assert pos_a.status_code == 201
    upd_pos = client.patch(
        f"/api/v1/organizations/positions/{pos_a.json()['id']}",
        headers={"Authorization": f"Bearer {token_a}"},
        json={"title": "Lead Concierge", "is_active": False},
    )
    assert upd_pos.status_code == 200
    assert upd_pos.json()["title"] == "Lead Concierge"
    assert upd_pos.json()["is_active"] is False

    # Cross-tenant structure edits rejected (404)
    assert (
        client.patch(
            f"/api/v1/organizations/departments/{dept_b.json()['id']}",
            headers={"Authorization": f"Bearer {token_a}"},
            json={"name": "Hijacked"},
        ).status_code
        == 404
    )
    assert (
        client.patch(
            f"/api/v1/organizations/locations/{loc_b.json()['id']}",
            headers={"Authorization": f"Bearer {token_a}"},
            json={"name": "Hijacked"},
        ).status_code
        == 404
    )
    assert (
        client.patch(
            f"/api/v1/organizations/positions/{pos_a.json()['id']}",
            headers={"Authorization": f"Bearer {token_b}"},
            json={"title": "Hijacked"},
        ).status_code
        == 404
    )
    assert (
        client.patch(
            f"/api/v1/organizations/positions/{pos_a.json()['id']}",
            headers={"Authorization": f"Bearer {token_a}"},
            json={"department_id": dept_b.json()["id"]},
        ).status_code
        == 404
    )

    # 3. Terminals register + toggle + cross-tenant toggle blocked
    term_a = client.post(
        "/api/v1/terminals",
        headers={"Authorization": f"Bearer {token_a}"},
        json={
            "name": "Lobby Tablet",
            "device_identifier": "ALPHA-LOBBY-1",
            "location_id": loc_a.json()["id"],
        },
    )
    assert term_a.status_code == 201
    tog = client.patch(
        f"/api/v1/terminals/{term_a.json()['id']}/toggle",
        headers={"Authorization": f"Bearer {token_a}"},
    )
    assert tog.status_code == 200
    assert tog.json()["is_active"] is False
    assert (
        client.patch(
            f"/api/v1/terminals/{term_a.json()['id']}/toggle",
            headers={"Authorization": f"Bearer {token_b}"},
        ).status_code
        == 404
    )

    # 4. Holidays create, list, delete + cross-tenant isolation
    hol_a = client.post(
        "/api/v1/shifts/holidays",
        headers={"Authorization": f"Bearer {token_a}"},
        json={"name": "New Year", "holiday_date": "2026-09-11", "is_paid": True},
    )
    assert hol_a.status_code == 201
    assert (
        client.delete(
            f"/api/v1/shifts/holidays/{hol_a.json()['id']}",
            headers={"Authorization": f"Bearer {token_b}"},
        ).status_code
        == 404
    )
    assert (
        client.delete(
            f"/api/v1/shifts/holidays/{hol_a.json()['id']}",
            headers={"Authorization": f"Bearer {token_a}"},
        ).status_code
        == 204
    )

    # 5. Optional HR Manager permissions boundary & isolated audit logs
    hr_res = client.post(
        "/api/v1/organizations/users",
        headers={"Authorization": f"Bearer {token_a}"},
        json={
            "full_name": "HR Lead",
            "email": "hrlead@alpha.example.com",
            "password": "HrPassword!2026",
            "role_code": "hr_manager",
        },
    )
    assert hr_res.status_code == 201
    hr_token = _login(client, "hrlead@alpha.example.com", "HrPassword!2026")

    assert (
        client.patch(
            "/api/v1/organizations/profile",
            headers={"Authorization": f"Bearer {hr_token}"},
            json={"name": "Blocked"},
        ).status_code
        == 403
    )
    assert (
        client.post(
            "/api/v1/organizations/users",
            headers={"Authorization": f"Bearer {hr_token}"},
            json={
                "full_name": "Unauthorized",
                "email": "x@alpha.example.com",
                "password": "Password!2026",
                "role_code": "hr_manager",
            },
        ).status_code
        == 403
    )
    assert (
        client.get(
            "/api/v1/organizations/audit-logs",
            headers={"Authorization": f"Bearer {hr_token}"},
        ).status_code
        == 403
    )

    # Org A audit logs include Org A events and exclude Org B events
    logs_a = client.get(
        "/api/v1/organizations/audit-logs",
        headers={"Authorization": f"Bearer {token_a}"},
    )
    assert logs_a.status_code == 200
    assert all(item["organization_id"] == org_a["id"] for item in logs_a.json())
    assert any(item["action"] == "holiday.deleted" for item in logs_a.json())


def test_platform_admin_features_separation_and_org_lifecycle(
    client: TestClient, db: Session
) -> None:
    org_a, org_b, token_a, _ = _onboard_two_orgs(client, db)
    platform_token = _login(
        client, settings.PLATFORM_ADMIN_EMAIL, settings.PLATFORM_ADMIN_PASSWORD
    )

    # 1. Strict separation: org admin blocked on /platform/*; platform admin blocked on /organizations/*
    for path in [
        "/api/v1/platform/organizations",
        "/api/v1/platform/users",
        "/api/v1/platform/settings",
        "/api/v1/platform/audit-logs",
    ]:
        assert (
            client.get(path, headers={"Authorization": f"Bearer {token_a}"}).status_code
            == 403
        )

    for path in [
        "/api/v1/organizations/profile",
        "/api/v1/organizations/users",
        "/api/v1/organizations/audit-logs",
        "/api/v1/shifts/holidays",
    ]:
        assert (
            client.get(
                path, headers={"Authorization": f"Bearer {platform_token}"}
            ).status_code
            == 403
        )

    # 2. Organization search, status filter, detail & edit
    search_res = client.get(
        f"/api/v1/platform/organizations?search={org_a['slug']}&status=active",
        headers={"Authorization": f"Bearer {platform_token}"},
    )
    assert search_res.status_code == 200
    assert [o["id"] for o in search_res.json()] == [org_a["id"]]

    detail = client.get(
        f"/api/v1/platform/organizations/{org_b['id']}",
        headers={"Authorization": f"Bearer {platform_token}"},
    )
    assert detail.status_code == 200
    assert detail.json()["slug"] == org_b["slug"]

    edit_org = client.patch(
        f"/api/v1/platform/organizations/{org_a['id']}",
        headers={"Authorization": f"Bearer {platform_token}"},
        json={"name": "Alpha Resort & Spa", "timezone": "Africa/Nairobi"},
    )
    assert edit_org.status_code == 200
    assert edit_org.json()["name"] == "Alpha Resort & Spa"
    assert edit_org.json()["timezone"] == "Africa/Nairobi"

    # 3. Platform settings update
    ps_upd = client.patch(
        "/api/v1/platform/settings",
        headers={"Authorization": f"Bearer {platform_token}"},
        json={
            "platform_name": "NORAM Attendance Enterprise",
            "support_email": "ops@noram.example.com",
            "default_timezone": "Africa/Addis_Ababa",
            "maintenance_mode": False,
        },
    )
    assert ps_upd.status_code == 200
    assert ps_upd.json()["platform_name"] == "NORAM Attendance Enterprise"

    # 4. Platform user management & deactivation token_version revocation
    p_user_res = client.post(
        "/api/v1/platform/users",
        headers={"Authorization": f"Bearer {platform_token}"},
        json={
            "full_name": "Second Platform Admin",
            "email": "ops-admin@noram.example.com",
            "password": "PlatformOps!2026",
        },
    )
    assert p_user_res.status_code == 201
    p2_id = p_user_res.json()["id"]
    p2_token = _login(client, "ops-admin@noram.example.com", "PlatformOps!2026")
    assert (
        client.get(
            "/api/v1/auth/me", headers={"Authorization": f"Bearer {p2_token}"}
        ).status_code
        == 200
    )

    # Cannot deactivate own account
    me_res = client.get(
        "/api/v1/auth/me", headers={"Authorization": f"Bearer {platform_token}"}
    )
    self_deact = client.patch(
        f"/api/v1/platform/users/{me_res.json()['id']}",
        headers={"Authorization": f"Bearer {platform_token}"},
        json={"is_active": False},
    )
    assert self_deact.status_code == 403

    # Deactivate second platform admin -> immediate JWT revocation
    deact_p2 = client.patch(
        f"/api/v1/platform/users/{p2_id}",
        headers={"Authorization": f"Bearer {platform_token}"},
        json={"is_active": False},
    )
    assert deact_p2.status_code == 200
    p2_row = db.execute(
        select(User).where(User.email == "ops-admin@noram.example.com")
    ).scalar_one()
    assert p2_row.token_version == 2
    assert (
        client.get(
            "/api/v1/auth/me", headers={"Authorization": f"Bearer {p2_token}"}
        ).status_code
        == 401
    )

    # 5. Organization lifecycle: suspend blocks access + portal; reactivate restores access
    term_res = client.post(
        "/api/v1/terminals",
        headers={"Authorization": f"Bearer {token_a}"},
        json={"name": "Main Terminal", "device_identifier": "LC-TERM-1"},
    )
    assert term_res.status_code == 201
    term_headers = {"X-Terminal-Token": term_res.json()["terminal_token"]}

    susp = client.patch(
        f"/api/v1/platform/organizations/{org_a['id']}/status",
        headers={"Authorization": f"Bearer {platform_token}"},
        json={"status": "suspended"},
    )
    assert susp.status_code == 200
    assert (
        client.get(
            "/api/v1/organizations/profile",
            headers={"Authorization": f"Bearer {token_a}"},
        ).status_code
        == 403
    )
    assert (
        client.get(
            f"/api/v1/attendance/portal/context?org={org_a['slug']}",
            headers=term_headers,
        ).status_code
        == 403
    )

    react = client.patch(
        f"/api/v1/platform/organizations/{org_a['id']}/status",
        headers={"Authorization": f"Bearer {platform_token}"},
        json={"status": "active"},
    )
    assert react.status_code == 200
    assert (
        client.get(
            "/api/v1/organizations/profile",
            headers={"Authorization": f"Bearer {token_a}"},
        ).status_code
        == 200
    )

    # Platform audit logs filterable by action
    plat_logs = client.get(
        "/api/v1/platform/audit-logs?action=platform.user_updated",
        headers={"Authorization": f"Bearer {platform_token}"},
    )
    assert plat_logs.status_code == 200
    assert any(l["action"] == "platform.user_updated" for l in plat_logs.json())
