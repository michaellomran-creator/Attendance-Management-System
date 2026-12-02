from datetime import date, datetime, timedelta, timezone
import uuid
from zoneinfo import ZoneInfo

from fastapi.testclient import TestClient
import pytest
from sqlalchemy import event, func, select
from sqlalchemy.dialects import postgresql
from sqlalchemy.orm import Session

import app.services.attendance_service as attendance_service
from app.models.attendance import (
    AttendanceEvent,
    AttendanceSession,
    AttendanceSummary,
    BreakRecord,
)
from app.models.employee import Employee
from app.models.platform import AuditLog
from app.services.attendance_service import (
    _as_utc,
    end_employee_break,
    perform_check_in,
    perform_check_out,
    start_employee_break,
)
from tests.test_auth_and_tenancy import _login, _onboard_two_orgs
from tests.test_phase3_employee_password import _create_shift, _register_terminal


def test_manager_resolves_open_session_for_pin_only_employee_and_unblocks_checkin(
    client: TestClient, db: Session
) -> None:
    org_a, org_b, token_a, token_b = _onboard_two_orgs(client, db)
    org_uuid = uuid.UUID(org_a["id"])
    tz = ZoneInfo("Africa/Addis_Ababa")

    # PIN-only employee (create_user_account=False -> user_id is None)
    emp_res = client.post(
        "/api/v1/employees",
        headers={"Authorization": f"Bearer {token_a}"},
        json={
            "employee_code": "PIN-01",
            "first_name": "Abebe",
            "last_name": "Kassa",
            "phone_number": "+251911000401",
            "employment_start_date": "2026-01-01",
            "pin": "4321",
        },
    )
    assert emp_res.status_code == 201, emp_res.text
    emp_id = uuid.UUID(emp_res.json()["id"])
    emp_obj = db.get(Employee, emp_id)
    assert emp_obj is not None and emp_obj.user_id is None

    term = _register_terminal(client, token_a, "Main Kiosk", "KIOSK-D1-1")
    term_hdr = {"X-Terminal-Token": term["terminal_token"]}

    # Stale open session from 2 days ago (unlinked, shift_id=None, is_open=True)
    today_local = datetime.now(timezone.utc).astimezone(tz).date()
    stale_date = today_local - timedelta(days=2)
    stale_check_in = datetime.combine(
        stale_date, datetime.min.time().replace(hour=8), tzinfo=tz
    ).astimezone(timezone.utc)

    ci_stale = perform_check_in(
        db,
        organization_id=org_uuid,
        employee_code="PIN-01",
        pin="4321",
        now_utc=stale_check_in,
    )
    assert ci_stale.status == "present"

    # Employee is blocked from next-day kiosk check-in while stale session remains open
    blocked_next = client.post(
        "/api/v1/terminals/kiosk/check-in",
        headers=term_hdr,
        json={"employee_code": "PIN-01", "pin": "4321"},
    )
    assert blocked_next.status_code == 409

    # Dashboard surfaces stale_open_sessions & sessions filter returns stale session
    dash = client.get(
        "/api/v1/attendance/dashboard",
        headers={"Authorization": f"Bearer {token_a}"},
    )
    assert dash.status_code == 200
    assert dash.json()["stale_open_sessions"] == 1

    stale_list = client.get(
        "/api/v1/attendance/sessions?stale_only=true",
        headers={"Authorization": f"Bearer {token_a}"},
    )
    assert stale_list.status_code == 200
    assert len(stale_list.json()) == 1
    assert stale_list.json()[0]["id"] == str(ci_stale.session_id)
    assert stale_list.json()[0]["is_stale_open"] is True
    assert stale_list.json()[0]["is_unlinked"] is True
    assert stale_list.json()[0]["shift_name"] is None

    # Cross-tenant org admin cannot see or resolve Org A session (404)
    cross_res = client.post(
        f"/api/v1/attendance/sessions/{ci_stale.session_id}/resolve",
        headers={"Authorization": f"Bearer {token_b}"},
        json={
            "check_out_at": (stale_check_in + timedelta(hours=8)).isoformat(),
            "reason": "Cross-org hijack attempt",
        },
    )
    assert cross_res.status_code == 404

    # Invalid validations leave original session unchanged:
    # 1) Blank / whitespace-only reason -> 422
    blank_reason = client.post(
        f"/api/v1/attendance/sessions/{ci_stale.session_id}/resolve",
        headers={"Authorization": f"Bearer {token_a}"},
        json={
            "check_out_at": (stale_check_in + timedelta(hours=8)).isoformat(),
            "reason": "   ",
        },
    )
    assert blank_reason.status_code == 422

    # 2) Check-out earlier than check-in -> 422
    early_out = client.post(
        f"/api/v1/attendance/sessions/{ci_stale.session_id}/resolve",
        headers={"Authorization": f"Bearer {token_a}"},
        json={
            "check_out_at": (stale_check_in - timedelta(minutes=15)).isoformat(),
            "reason": "Wrong earlier timestamp",
        },
    )
    assert early_out.status_code == 422

    # 3) Naive timestamp -> 422
    naive_out = client.post(
        f"/api/v1/attendance/sessions/{ci_stale.session_id}/resolve",
        headers={"Authorization": f"Bearer {token_a}"},
        json={
            "check_out_at": f"{stale_date.isoformat()}T17:00:00",
            "reason": "Missing offset",
        },
    )
    assert naive_out.status_code == 422

    db.expire_all()
    untouched = db.get(AttendanceSession, ci_stale.session_id)
    assert untouched is not None and untouched.is_open is True and untouched.check_out_at is None

    # Valid manager resolution (without shift_id required) closes unlinked stale session
    resolved_out_utc = stale_check_in + timedelta(hours=8)  # 16:00 local -> 480m
    res_ok = client.post(
        f"/api/v1/attendance/sessions/{ci_stale.session_id}/resolve",
        headers={"Authorization": f"Bearer {token_a}"},
        json={
            "check_out_at": resolved_out_utc.astimezone(tz).isoformat(),
            "reason": "Verified supervisor gate log for missed check-out",
        },
    )
    assert res_ok.status_code == 200, res_ok.text
    body = res_ok.json()
    assert body["is_open"] is False
    assert body["is_stale_open"] is False
    assert body["gross_minutes"] == 480
    assert body["net_minutes"] == 480
    assert body["status"] == "present"

    # Repeated resolution -> 409 Conflict
    repeat_res = client.post(
        f"/api/v1/attendance/sessions/{ci_stale.session_id}/resolve",
        headers={"Authorization": f"Bearer {token_a}"},
        json={
            "check_out_at": (stale_check_in + timedelta(hours=9)).isoformat(),
            "reason": "Duplicate attempt",
        },
    )
    assert repeat_res.status_code == 409

    # AuditLog & AttendanceEvent preserve original & updated values
    evt = db.execute(
        select(AttendanceEvent).where(
            AttendanceEvent.session_id == ci_stale.session_id,
            AttendanceEvent.event_type == "manager_resolution",
        )
    ).scalar_one_or_none()
    assert evt is not None
    assert evt.metadata_json["reason"] == "Verified supervisor gate log for missed check-out"
    assert evt.metadata_json["original_values"]["is_open"] is True
    assert evt.metadata_json["updated_values"]["gross_minutes"] == 480

    audit = db.execute(
        select(AuditLog).where(
            AuditLog.action == "attendance_session.resolved",
            AuditLog.entity_id == str(ci_stale.session_id),
        )
    ).scalar_one_or_none()
    assert audit is not None
    assert audit.reason == "Verified supervisor gate log for missed check-out"
    assert audit.metadata_json["original_values"]["check_out_at"] is None
    assert audit.metadata_json["updated_values"]["net_minutes"] == 480

    # Employee can now check in again via kiosk and check out normally
    next_ci = client.post(
        "/api/v1/terminals/kiosk/check-in",
        headers=term_hdr,
        json={"employee_code": "PIN-01", "pin": "4321"},
    )
    assert next_ci.status_code == 200, next_ci.text
    next_co = client.post(
        "/api/v1/terminals/kiosk/check-out",
        headers=term_hdr,
        json={"employee_code": "PIN-01", "pin": "4321"},
    )
    assert next_co.status_code == 200, next_co.text


def test_resolution_authorization_self_block_department_scope_and_break_guards(
    client: TestClient, db: Session
) -> None:
    org_a, _, token_a, _ = _onboard_two_orgs(client, db)
    org_uuid = uuid.UUID(org_a["id"])
    tz = ZoneInfo("Africa/Addis_Ababa")

    d1 = client.post(
        "/api/v1/organizations/departments",
        headers={"Authorization": f"Bearer {token_a}"},
        json={"name": "Front Desk", "code": "FD"},
    ).json()["id"]
    d2 = client.post(
        "/api/v1/organizations/departments",
        headers={"Authorization": f"Bearer {token_a}"},
        json={"name": "Kitchen", "code": "KIT"},
    ).json()["id"]

    # Department Manager scoped ONLY to Front Desk (d1) AND linked to an Employee record in d1
    dm_res = client.post(
        "/api/v1/organizations/users",
        headers={"Authorization": f"Bearer {token_a}"},
        json={
            "full_name": "FD Manager",
            "email": "fdmgr@alpha.example.com",
            "password": "ManagerPass!2026",
            "role_code": "department_manager",
            "assigned_department_ids": [d1],
        },
    )
    assert dm_res.status_code == 201
    dm_user_id = uuid.UUID(dm_res.json()["id"])
    dm_token = _login(client, "fdmgr@alpha.example.com", "ManagerPass!2026")

    dm_emp_res = client.post(
        "/api/v1/employees",
        headers={"Authorization": f"Bearer {token_a}"},
        json={
            "employee_code": "MGR-D1",
            "first_name": "Mgr",
            "last_name": "One",
            "phone_number": "+251911000402",
            "department_id": d1,
            "employment_start_date": "2026-01-01",
            "pin": "5555",
        },
    ).json()
    dm_emp = db.get(Employee, uuid.UUID(dm_emp_res["id"]))
    assert dm_emp is not None
    dm_emp.user_id = dm_user_id
    db.commit()

    # Employee with user account in Front Desk (role=employee)
    worker_res = client.post(
        "/api/v1/employees",
        headers={"Authorization": f"Bearer {token_a}"},
        json={
            "employee_code": "EMP-D1",
            "first_name": "Worker",
            "last_name": "One",
            "email": "worker@alpha.example.com",
            "phone_number": "+251911000403",
            "department_id": d1,
            "employment_start_date": "2026-01-01",
            "pin": "6666",
            "create_user_account": True,
            "user_password": "WorkerPass!2026",
        },
    ).json()
    worker_token = _login(client, "worker@alpha.example.com", "WorkerPass!2026")
    worker_obj = db.get(Employee, uuid.UUID(worker_res["id"]))
    assert worker_obj is not None

    # Kitchen employee (d2, PIN-only)
    k_emp_res = client.post(
        "/api/v1/employees",
        headers={"Authorization": f"Bearer {token_a}"},
        json={
            "employee_code": "KIT-D2",
            "first_name": "Chef",
            "last_name": "Two",
            "phone_number": "+251911000404",
            "department_id": d2,
            "employment_start_date": "2026-01-01",
            "pin": "7777",
        },
    ).json()

    ci_time = datetime(2026, 5, 18, 8, 0, tzinfo=tz).astimezone(timezone.utc)
    ci_mgr = perform_check_in(db, organization_id=org_uuid, employee_code="MGR-D1", pin="5555", now_utc=ci_time)
    ci_w = perform_check_in(db, organization_id=org_uuid, employee_code="EMP-D1", pin="6666", now_utc=ci_time)
    ci_k = perform_check_in(db, organization_id=org_uuid, employee_code="KIT-D2", pin="7777", now_utc=ci_time)

    # Open break on EMP-D1 starting at 12:00 local
    brk = start_employee_break(
        db,
        organization_id=org_uuid,
        employee=worker_obj,
        now_utc=datetime(2026, 5, 18, 12, 0, tzinfo=tz).astimezone(timezone.utc),
    )

    # 1. Ordinary employee cannot resolve any session -> 403
    emp_attempt = client.post(
        f"/api/v1/attendance/sessions/{ci_k.session_id}/resolve",
        headers={"Authorization": f"Bearer {worker_token}"},
        json={"check_out_at": (ci_time + timedelta(hours=8)).isoformat(), "reason": "Unauthorized"},
    )
    assert emp_attempt.status_code == 403

    # 2. Manager cannot resolve own open session -> 403
    self_attempt = client.post(
        f"/api/v1/attendance/sessions/{ci_mgr.session_id}/resolve",
        headers={"Authorization": f"Bearer {dm_token}"},
        json={"check_out_at": (ci_time + timedelta(hours=8)).isoformat(), "reason": "Self resolve"},
    )
    assert self_attempt.status_code == 403

    # 3. Department manager cannot resolve session outside permitted department (d2) -> 403
    out_dept_attempt = client.post(
        f"/api/v1/attendance/sessions/{ci_k.session_id}/resolve",
        headers={"Authorization": f"Bearer {dm_token}"},
        json={"check_out_at": (ci_time + timedelta(hours=8)).isoformat(), "reason": "Wrong dept"},
    )
    assert out_dept_attempt.status_code == 403

    # 4. Break interval guard: check-out at 11:30 (before open break at 12:00) -> 422, session & break untouched
    bad_brk_attempt = client.post(
        f"/api/v1/attendance/sessions/{ci_w.session_id}/resolve",
        headers={"Authorization": f"Bearer {dm_token}"},
        json={
            "check_out_at": datetime(2026, 5, 18, 11, 30, tzinfo=tz).astimezone(timezone.utc).isoformat(),
            "reason": "Invalid early checkout",
        },
    )
    assert bad_brk_attempt.status_code == 422

    db.expire_all()
    unchanged_sess = db.get(AttendanceSession, ci_w.session_id)
    unchanged_brk = db.get(BreakRecord, brk.id)
    assert unchanged_sess is not None and unchanged_sess.is_open is True
    assert unchanged_brk is not None and unchanged_brk.is_open is True

    # 5. Department manager CAN resolve permitted department session at 16:00 -> closes break (240m) + session (480m gross, 240m net)
    ok_dm = client.post(
        f"/api/v1/attendance/sessions/{ci_w.session_id}/resolve",
        headers={"Authorization": f"Bearer {dm_token}"},
        json={
            "check_out_at": datetime(2026, 5, 18, 16, 0, tzinfo=tz).astimezone(timezone.utc).isoformat(),
            "reason": "Verified Front Desk sign-out sheet",
        },
    )
    assert ok_dm.status_code == 200, ok_dm.text
    assert ok_dm.json()["gross_minutes"] == 480
    assert ok_dm.json()["break_minutes"] == 240
    assert ok_dm.json()["net_minutes"] == 240


def test_unlinked_session_review_shift_assignment_and_isolation(
    client: TestClient, db: Session
) -> None:
    org_a, org_b, token_a, token_b = _onboard_two_orgs(client, db)
    org_a_uuid = uuid.UUID(org_a["id"])
    tz = ZoneInfo("Africa/Addis_Ababa")

    d1 = client.post(
        "/api/v1/organizations/departments",
        headers={"Authorization": f"Bearer {token_a}"},
        json={"name": "Nursing", "code": "NUR"},
    ).json()["id"]
    d2 = client.post(
        "/api/v1/organizations/departments",
        headers={"Authorization": f"Bearer {token_a}"},
        json={"name": "Security", "code": "SEC"},
    ).json()["id"]

    dm_res = client.post(
        "/api/v1/organizations/users",
        headers={"Authorization": f"Bearer {token_a}"},
        json={
            "full_name": "Nurse Manager",
            "email": "nursemgr@alpha.example.com",
            "password": "ManagerPass!2026",
            "role_code": "department_manager",
            "assigned_department_ids": [d1],
        },
    )
    assert dm_res.status_code == 201
    dm_token = _login(client, "nursemgr@alpha.example.com", "ManagerPass!2026")

    eligible_shift = _create_shift(client, token_a, "Day Ward", "08:00:00", "16:00:00")
    ineligible_shift = _create_shift(client, token_a, "Night Guard", "22:00:00", "06:00:00")
    org_b_shift = _create_shift(client, token_b, "Beta Shift", "08:00:00", "16:00:00")

    emp_d1_res = client.post(
        "/api/v1/employees",
        headers={"Authorization": f"Bearer {token_a}"},
        json={
            "employee_code": "NUR-01",
            "first_name": "Tigist",
            "last_name": "Haile",
            "phone_number": "+251911000405",
            "department_id": d1,
            "employment_start_date": "2026-01-01",
            "pin": "8888",
        },
    ).json()
    emp_d2_res = client.post(
        "/api/v1/employees",
        headers={"Authorization": f"Bearer {token_a}"},
        json={
            "employee_code": "SEC-01",
            "first_name": "Bekele",
            "last_name": "Desta",
            "phone_number": "+251911000406",
            "department_id": d2,
            "employment_start_date": "2026-01-01",
            "pin": "9999",
        },
    ).json()

    assert (
        client.post(
            "/api/v1/shifts/assignments",
            headers={"Authorization": f"Bearer {token_a}"},
            json={
                "shift_id": eligible_shift["id"],
                "employee_id": emp_d1_res["id"],
                "effective_from": "2026-01-01",
            },
        ).status_code
        == 201
    )

    # NUR-01 checks in 1h early (07:00 for 08:00 shift -> unlinked, shift_id=None)
    ci_early = perform_check_in(
        db,
        organization_id=org_a_uuid,
        employee_code="NUR-01",
        pin="8888",
        now_utc=datetime(2026, 5, 19, 7, 0, tzinfo=tz).astimezone(timezone.utc),
    )
    # SEC-01 checks in unlinked (no shift assigned)
    ci_sec = perform_check_in(
        db,
        organization_id=org_a_uuid,
        employee_code="SEC-01",
        pin="9999",
        now_utc=datetime(2026, 5, 19, 8, 0, tzinfo=tz).astimezone(timezone.utc),
    )

    # Unlinked filter shows unlinked sessions cleanly
    unlinked_list = client.get(
        "/api/v1/attendance/sessions?unlinked_only=true",
        headers={"Authorization": f"Bearer {dm_token}"},
    )
    assert unlinked_list.status_code == 200
    assert [row["id"] for row in unlinked_list.json()] == [str(ci_early.session_id)]  # d1 only!
    assert unlinked_list.json()[0]["is_unlinked"] is True

    # 1. Cross-organization shift rejected (404), left unlinked
    cross_shift = client.post(
        f"/api/v1/attendance/sessions/{ci_early.session_id}/assign-shift",
        headers={"Authorization": f"Bearer {token_a}"},
        json={"shift_id": org_b_shift["id"], "reason": "Cross org"},
    )
    assert cross_shift.status_code == 404

    # 2. Ineligible shift (not assigned to employee) rejected (403), left unlinked
    unassigned_shift = client.post(
        f"/api/v1/attendance/sessions/{ci_early.session_id}/assign-shift",
        headers={"Authorization": f"Bearer {token_a}"},
        json={"shift_id": ineligible_shift["id"], "reason": "Not assigned"},
    )
    assert unassigned_shift.status_code == 403

    # 3. Department manager cannot assign/review session in d2 -> 403
    out_dept_assign = client.post(
        f"/api/v1/attendance/sessions/{ci_sec.session_id}/assign-shift",
        headers={"Authorization": f"Bearer {dm_token}"},
        json={"shift_id": eligible_shift["id"], "reason": "Out of department"},
    )
    assert out_dept_assign.status_code == 403

    db.expire_all()
    still_unlinked = db.get(AttendanceSession, ci_early.session_id)
    assert still_unlinked is not None and still_unlinked.shift_id is None

    # 4. Manager assigns valid eligible shift (even after session has been checked out or while open)
    assign_ok = client.post(
        f"/api/v1/attendance/sessions/{ci_early.session_id}/assign-shift",
        headers={"Authorization": f"Bearer {dm_token}"},
        json={
            "shift_id": eligible_shift["id"],
            "reason": "Approved early arrival for Day Ward handover",
        },
    )
    assert assign_ok.status_code == 200, assign_ok.text
    assert assign_ok.json()["shift_id"] == eligible_shift["id"]
    assert assign_ok.json()["shift_name"] == "Day Ward"
    assert assign_ok.json()["is_unlinked"] is False
    assert assign_ok.json()["status"] == "on_time"

    # Re-assigning already linked session fails -> 409
    dup_assign = client.post(
        f"/api/v1/attendance/sessions/{ci_early.session_id}/assign-shift",
        headers={"Authorization": f"Bearer {dm_token}"},
        json={"shift_id": eligible_shift["id"], "reason": "Duplicate"},
    )
    assert dup_assign.status_code == 409

    # AuditLog + AttendanceEvent verified
    audit = db.execute(
        select(AuditLog).where(
            AuditLog.action == "attendance_session.shift_assigned",
            AuditLog.entity_id == str(ci_early.session_id),
        )
    ).scalar_one_or_none()
    assert audit is not None
    assert audit.reason == "Approved early arrival for Day Ward handover"
    assert audit.metadata_json["original_values"]["shift_id"] is None
    assert audit.metadata_json["updated_values"]["shift_id"] == eligible_shift["id"]


def test_transaction_rollback_when_audit_log_fails(
    db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.core.database import get_db
    from app.main import app

    def override_get_db():
        yield db

    app.dependency_overrides[get_db] = override_get_db
    try:
        with TestClient(app, raise_server_exceptions=False) as no_raise_client:
            org_a, _, token_a, _ = _onboard_two_orgs(no_raise_client, db)
            org_uuid = uuid.UUID(org_a["id"])
            tz = ZoneInfo("Africa/Addis_Ababa")

            shift = _create_shift(no_raise_client, token_a, "Day Ward", "08:00:00", "16:00:00")
            emp_res = no_raise_client.post(
                "/api/v1/employees",
                headers={"Authorization": f"Bearer {token_a}"},
                json={
                    "employee_code": "RB-01",
                    "first_name": "Dawit",
                    "last_name": "Mengistu",
                    "phone_number": "+251911000410",
                    "employment_start_date": "2026-01-01",
                    "pin": "1122",
                },
            ).json()
            emp_id = uuid.UUID(emp_res["id"])
            emp_obj = db.get(Employee, emp_id)
            assert emp_obj is not None

            assert (
                no_raise_client.post(
                    "/api/v1/shifts/assignments",
                    headers={"Authorization": f"Bearer {token_a}"},
                    json={
                        "shift_id": shift["id"],
                        "employee_id": str(emp_id),
                        "effective_from": "2026-01-01",
                    },
                ).status_code
                == 201
            )

            # Open unlinked session with an open break
            ci_utc = datetime(2026, 5, 20, 7, 0, tzinfo=tz).astimezone(timezone.utc)
            ci = perform_check_in(
                db,
                organization_id=org_uuid,
                employee_code="RB-01",
                pin="1122",
                now_utc=ci_utc,
            )
            brk = start_employee_break(
                db,
                organization_id=org_uuid,
                employee=emp_obj,
                now_utc=datetime(2026, 5, 20, 12, 0, tzinfo=tz).astimezone(timezone.utc),
            )

            pre_audit_count = db.execute(select(func.count(AuditLog.id))).scalar_one()
            pre_event_count = db.execute(select(func.count(AttendanceEvent.id))).scalar_one()
            pre_summary_count = db.execute(select(func.count(AttendanceSummary.id))).scalar_one()

            def _boom(*args, **kwargs):
                raise RuntimeError("Simulated audit log persistence failure")

            monkeypatch.setattr(attendance_service, "record_audit_log", _boom)

            # 1) Resolution failure during audit logging must roll back session, break, summary, and event writes
            res_fail = no_raise_client.post(
                f"/api/v1/attendance/sessions/{ci.session_id}/resolve",
                headers={"Authorization": f"Bearer {token_a}"},
                json={
                    "check_out_at": datetime(2026, 5, 20, 16, 0, tzinfo=tz)
                    .astimezone(timezone.utc)
                    .isoformat(),
                    "reason": "Audit failure rollback check",
                },
            )
            assert res_fail.status_code == 500

            db.expire_all()
            sess_after_resolve_fail = db.get(AttendanceSession, ci.session_id)
            brk_after_resolve_fail = db.get(BreakRecord, brk.id)
            assert sess_after_resolve_fail is not None
            assert sess_after_resolve_fail.is_open is True
            assert sess_after_resolve_fail.check_out_at is None
            assert sess_after_resolve_fail.gross_minutes == 0
            assert sess_after_resolve_fail.net_minutes == 0
            assert brk_after_resolve_fail is not None
            assert brk_after_resolve_fail.is_open is True
            assert brk_after_resolve_fail.break_end_at is None
            assert db.execute(select(func.count(AuditLog.id))).scalar_one() == pre_audit_count
            assert db.execute(select(func.count(AttendanceEvent.id))).scalar_one() == pre_event_count
            assert db.execute(select(func.count(AttendanceSummary.id))).scalar_one() == pre_summary_count

            # 2) Shift assignment failure during audit logging must roll back shift_id, summary, and event writes
            assign_fail = no_raise_client.post(
                f"/api/v1/attendance/sessions/{ci.session_id}/assign-shift",
                headers={"Authorization": f"Bearer {token_a}"},
                json={"shift_id": shift["id"], "reason": "Audit failure assign rollback check"},
            )
            assert assign_fail.status_code == 500

            db.expire_all()
            sess_after_assign_fail = db.get(AttendanceSession, ci.session_id)
            assert sess_after_assign_fail is not None
            assert sess_after_assign_fail.shift_id is None
            assert sess_after_assign_fail.is_open is True
            assert sess_after_assign_fail.status == "present"
            assert db.execute(select(func.count(AuditLog.id))).scalar_one() == pre_audit_count
            assert db.execute(select(func.count(AttendanceEvent.id))).scalar_one() == pre_event_count
            assert db.execute(select(func.count(AttendanceSummary.id))).scalar_one() == pre_summary_count
    finally:
        app.dependency_overrides.clear()


def test_assign_shift_preserves_attendance_data_and_supports_terminal_checkouts(
    client: TestClient, db: Session
) -> None:
    org_a, _, token_a, _ = _onboard_two_orgs(client, db)
    org_uuid = uuid.UUID(org_a["id"])
    tz = ZoneInfo("Africa/Addis_Ababa")

    shift = _create_shift(client, token_a, "Day Operations", "08:00:00", "16:00:00")
    term = _register_terminal(client, token_a, "Main Gate", "KIOSK-D1-PRES")
    term_hdr = {"X-Terminal-Token": term["terminal_token"]}

    # PIN-only employee for kiosk check-out + closed-session recalculation
    pin_emp = client.post(
        "/api/v1/employees",
        headers={"Authorization": f"Bearer {token_a}"},
        json={
            "employee_code": "PRES-PIN",
            "first_name": "Hanna",
            "last_name": "Girma",
            "phone_number": "+251911000411",
            "employment_start_date": "2026-01-01",
            "pin": "2233",
        },
    ).json()
    pin_emp_id = uuid.UUID(pin_emp["id"])

    # Password-enabled employee for portal check-out verification
    portal_emp = client.post(
        "/api/v1/employees",
        headers={"Authorization": f"Bearer {token_a}"},
        json={
            "employee_code": "PRES-PRT",
            "first_name": "Yonas",
            "last_name": "Bekele",
            "phone_number": "+251911000412",
            "employment_start_date": "2026-01-01",
            "password": "PortalPass!2026",
        },
    ).json()
    portal_emp_id = uuid.UUID(portal_emp["id"])

    # Case A: Checked-out unlinked session with break retains punches/work_date while recalculating shift totals
    past_ci_utc = datetime(2026, 5, 21, 9, 0, tzinfo=tz).astimezone(timezone.utc)  # 1h late vs 08:00
    past_co_utc = datetime(2026, 5, 21, 17, 0, tzinfo=tz).astimezone(timezone.utc)  # 480m gross
    closed_ci = perform_check_in(
        db,
        organization_id=org_uuid,
        employee_code="PRES-PIN",
        pin="2233",
        now_utc=past_ci_utc,
    )
    pin_emp_obj = db.get(Employee, pin_emp_id)
    assert pin_emp_obj is not None
    brk = start_employee_break(
        db,
        organization_id=org_uuid,
        employee=pin_emp_obj,
        now_utc=datetime(2026, 5, 21, 12, 0, tzinfo=tz).astimezone(timezone.utc),
    )
    end_employee_break(
        db,
        organization_id=org_uuid,
        employee=pin_emp_obj,
        now_utc=datetime(2026, 5, 21, 12, 30, tzinfo=tz).astimezone(timezone.utc),
    )
    perform_check_out(
        db,
        organization_id=org_uuid,
        employee_code="PRES-PIN",
        pin="2233",
        now_utc=past_co_utc,
    )

    assert (
        client.post(
            "/api/v1/shifts/assignments",
            headers={"Authorization": f"Bearer {token_a}"},
            json={
                "shift_id": shift["id"],
                "employee_id": str(pin_emp_id),
                "effective_from": "2026-01-01",
            },
        ).status_code
        == 201
    )
    assert (
        client.post(
            "/api/v1/shifts/assignments",
            headers={"Authorization": f"Bearer {token_a}"},
            json={
                "shift_id": shift["id"],
                "employee_id": str(portal_emp_id),
                "effective_from": "2026-01-01",
            },
        ).status_code
        == 201
    )

    orig_events = (
        db.execute(
            select(AttendanceEvent)
            .where(AttendanceEvent.session_id == closed_ci.session_id)
            .order_by(AttendanceEvent.event_timestamp.asc())
        )
        .scalars()
        .all()
    )
    orig_event_snapshots = [(e.id, e.event_type, e.event_timestamp) for e in orig_events]

    assign_closed = client.post(
        f"/api/v1/attendance/sessions/{closed_ci.session_id}/assign-shift",
        headers={"Authorization": f"Bearer {token_a}"},
        json={"shift_id": shift["id"], "reason": "Link completed unlinked session to Day Operations"},
    )
    assert assign_closed.status_code == 200, assign_closed.text
    closed_body = assign_closed.json()
    assert closed_body["work_date"] == "2026-05-21"
    assert (
        _as_utc(datetime.fromisoformat(closed_body["check_in_at"].replace("Z", "+00:00")))
        == past_ci_utc
    )
    assert (
        _as_utc(datetime.fromisoformat(closed_body["check_out_at"].replace("Z", "+00:00")))
        == past_co_utc
    )
    assert closed_body["is_open"] is False
    assert closed_body["is_late"] is True
    assert closed_body["late_minutes"] == 60
    assert closed_body["gross_minutes"] == 480
    assert closed_body["break_minutes"] == 30
    assert closed_body["net_minutes"] == 450
    assert closed_body["status"] == "late"

    db.expire_all()
    brk_after = db.get(BreakRecord, brk.id)
    assert brk_after is not None and brk_after.duration_minutes == 30
    events_after = (
        db.execute(
            select(AttendanceEvent)
            .where(AttendanceEvent.session_id == closed_ci.session_id)
            .order_by(AttendanceEvent.event_timestamp.asc())
        )
        .scalars()
        .all()
    )
    assert [(e.id, e.event_type, e.event_timestamp) for e in events_after[: len(orig_event_snapshots)]] == orig_event_snapshots

    # Case B: Open unlinked session -> assign shift -> normal kiosk check-out succeeds
    today_local = datetime.now(timezone.utc).astimezone(tz).date()
    early_today_utc = datetime.combine(
        today_local, datetime.min.time().replace(hour=6), tzinfo=tz
    ).astimezone(timezone.utc)
    if early_today_utc > datetime.now(timezone.utc):
        early_today_utc = datetime.now(timezone.utc) - timedelta(minutes=15)

    # Create unlinked open session (simulating punch before shift window / before shift assignment)
    open_kiosk = AttendanceSession(
        organization_id=org_uuid,
        employee_id=pin_emp_id,
        shift_id=None,
        work_date=today_local,
        check_in_at=early_today_utc,
        status="present",
        is_open=True,
    )
    db.add(open_kiosk)
    db.commit()
    db.refresh(open_kiosk)

    assign_open = client.post(
        f"/api/v1/attendance/sessions/{open_kiosk.id}/assign-shift",
        headers={"Authorization": f"Bearer {token_a}"},
        json={"shift_id": shift["id"], "reason": "Link open early punch before check-out"},
    )
    assert assign_open.status_code == 200, assign_open.text
    assert assign_open.json()["work_date"] == today_local.isoformat()
    assert assign_open.json()["is_open"] is True
    assert assign_open.json()["check_out_at"] is None

    kiosk_co = client.post(
        "/api/v1/terminals/kiosk/check-out",
        headers=term_hdr,
        json={"employee_code": "PRES-PIN", "pin": "2233"},
    )
    assert kiosk_co.status_code == 200, kiosk_co.text
    assert kiosk_co.json()["action"] == "check_out"
    assert kiosk_co.json()["session_id"] == str(open_kiosk.id)

    # Case C: Open unlinked session -> assign shift -> normal portal check-out succeeds
    open_portal = AttendanceSession(
        organization_id=org_uuid,
        employee_id=portal_emp_id,
        shift_id=None,
        work_date=today_local,
        check_in_at=early_today_utc,
        status="present",
        is_open=True,
    )
    db.add(open_portal)
    db.commit()
    db.refresh(open_portal)

    assign_portal = client.post(
        f"/api/v1/attendance/sessions/{open_portal.id}/assign-shift",
        headers={"Authorization": f"Bearer {token_a}"},
        json={"shift_id": shift["id"], "reason": "Link open portal employee session"},
    )
    assert assign_portal.status_code == 200, assign_portal.text

    portal_co = client.post(
        "/api/v1/attendance/portal/check-out",
        headers=term_hdr,
        json={
            "organization_slug": org_a["slug"],
            "shift_id": shift["id"],
            "employee_code": "PRES-PRT",
            "password": "PortalPass!2026",
        },
    )
    assert portal_co.status_code == 200, portal_co.text
    assert portal_co.json()["action"] == "check_out"
    assert portal_co.json()["session_id"] == str(open_portal.id)


def test_assign_shift_complete_authorization_boundaries(
    client: TestClient, db: Session
) -> None:
    org_a, _, token_a, token_b = _onboard_two_orgs(client, db)
    org_uuid = uuid.UUID(org_a["id"])
    tz = ZoneInfo("Africa/Addis_Ababa")

    d1 = client.post(
        "/api/v1/organizations/departments",
        headers={"Authorization": f"Bearer {token_a}"},
        json={"name": "Front Desk", "code": "FD"},
    ).json()["id"]
    d2 = client.post(
        "/api/v1/organizations/departments",
        headers={"Authorization": f"Bearer {token_a}"},
        json={"name": "Logistics", "code": "LOG"},
    ).json()["id"]

    shift_a = _create_shift(client, token_a, "General Shift", "08:00:00", "16:00:00")

    dm_res = client.post(
        "/api/v1/organizations/users",
        headers={"Authorization": f"Bearer {token_a}"},
        json={
            "full_name": "FD Manager",
            "email": "fdmgr.assign@alpha.example.com",
            "password": "ManagerPass!2026",
            "role_code": "department_manager",
            "assigned_department_ids": [d1],
        },
    ).json()
    dm_token = _login(client, "fdmgr.assign@alpha.example.com", "ManagerPass!2026")

    # Linked manager employee in d1
    mgr_emp = client.post(
        "/api/v1/employees",
        headers={"Authorization": f"Bearer {token_a}"},
        json={
            "employee_code": "AUTH-MGR",
            "first_name": "Selam",
            "last_name": "Manager",
            "phone_number": "+251911000420",
            "department_id": d1,
            "employment_start_date": "2026-01-01",
            "pin": "1010",
        },
    ).json()
    mgr_emp_obj = db.get(Employee, uuid.UUID(mgr_emp["id"]))
    assert mgr_emp_obj is not None
    mgr_emp_obj.user_id = uuid.UUID(dm_res["id"])
    db.commit()

    # Ordinary employee with user account in d1
    worker_emp = client.post(
        "/api/v1/employees",
        headers={"Authorization": f"Bearer {token_a}"},
        json={
            "employee_code": "AUTH-EMP",
            "first_name": "Biniyam",
            "last_name": "Worker",
            "email": "biniyam.assign@alpha.example.com",
            "phone_number": "+251911000421",
            "department_id": d1,
            "employment_start_date": "2026-01-01",
            "pin": "2020",
            "create_user_account": True,
            "user_password": "WorkerPass!2026",
        },
    ).json()
    worker_token = _login(client, "biniyam.assign@alpha.example.com", "WorkerPass!2026")

    # Employee with no department (department_id=None)
    nodept_emp = client.post(
        "/api/v1/employees",
        headers={"Authorization": f"Bearer {token_a}"},
        json={
            "employee_code": "AUTH-ND",
            "first_name": "Mulu",
            "last_name": "NoDept",
            "phone_number": "+251911000422",
            "employment_start_date": "2026-01-01",
            "pin": "3030",
        },
    ).json()

    # Employee in another department (d2)
    other_dept_emp = client.post(
        "/api/v1/employees",
        headers={"Authorization": f"Bearer {token_a}"},
        json={
            "employee_code": "AUTH-D2",
            "first_name": "Tadesse",
            "last_name": "Logistics",
            "phone_number": "+251911000423",
            "department_id": d2,
            "employment_start_date": "2026-01-01",
            "pin": "4040",
        },
    ).json()

    for emp_id_str in [mgr_emp["id"], worker_emp["id"], nodept_emp["id"], other_dept_emp["id"]]:
        assert (
            client.post(
                "/api/v1/shifts/assignments",
                headers={"Authorization": f"Bearer {token_a}"},
                json={
                    "shift_id": shift_a["id"],
                    "employee_id": emp_id_str,
                    "effective_from": "2026-01-01",
                },
            ).status_code
            == 201
        )

    ci_utc = datetime(2026, 5, 22, 7, 0, tzinfo=tz).astimezone(timezone.utc)
    s_mgr = perform_check_in(db, organization_id=org_uuid, employee_code="AUTH-MGR", pin="1010", now_utc=ci_utc)
    s_worker = perform_check_in(db, organization_id=org_uuid, employee_code="AUTH-EMP", pin="2020", now_utc=ci_utc)
    s_nodept = perform_check_in(db, organization_id=org_uuid, employee_code="AUTH-ND", pin="3030", now_utc=ci_utc)
    s_d2 = perform_check_in(db, organization_id=org_uuid, employee_code="AUTH-D2", pin="4040", now_utc=ci_utc)

    # All are unlinked (punched outside 08:00 shift window before resolution changes or intentionally clear shift_id)
    for sid in [s_mgr.session_id, s_worker.session_id, s_nodept.session_id, s_d2.session_id]:
        sess = db.get(AttendanceSession, sid)
        assert sess is not None
        sess.shift_id = None
    db.commit()

    # 1. Org B admin attempting to assign a shift to Org A's session -> 404
    assert (
        client.post(
            f"/api/v1/attendance/sessions/{s_worker.session_id}/assign-shift",
            headers={"Authorization": f"Bearer {token_b}"},
            json={"shift_id": shift_a["id"], "reason": "Cross-tenant session hijack"},
        ).status_code
        == 404
    )

    # 2. Ordinary employee attempting assignment -> 403
    assert (
        client.post(
            f"/api/v1/attendance/sessions/{s_worker.session_id}/assign-shift",
            headers={"Authorization": f"Bearer {worker_token}"},
            json={"shift_id": shift_a["id"], "reason": "Employee self-escalate"},
        ).status_code
        == 403
    )

    # 3. Manager attempting to assign their own session -> 403
    assert (
        client.post(
            f"/api/v1/attendance/sessions/{s_mgr.session_id}/assign-shift",
            headers={"Authorization": f"Bearer {dm_token}"},
            json={"shift_id": shift_a["id"], "reason": "Manager own session"},
        ).status_code
        == 403
    )

    # 4. Department manager attempting assignment for employee with no department -> 403
    assert (
        client.post(
            f"/api/v1/attendance/sessions/{s_nodept.session_id}/assign-shift",
            headers={"Authorization": f"Bearer {dm_token}"},
            json={"shift_id": shift_a["id"], "reason": "Employee has no department"},
        ).status_code
        == 403
    )

    # 5. Department manager assigning session outside permitted department -> 403
    assert (
        client.post(
            f"/api/v1/attendance/sessions/{s_d2.session_id}/assign-shift",
            headers={"Authorization": f"Bearer {dm_token}"},
            json={"shift_id": shift_a["id"], "reason": "Out of department"},
        ).status_code
        == 403
    )

    db.expire_all()
    for sid in [s_mgr.session_id, s_worker.session_id, s_nodept.session_id, s_d2.session_id]:
        s_after = db.get(AttendanceSession, sid)
        assert s_after is not None and s_after.shift_id is None
    assert (
        db.execute(
            select(func.count(AuditLog.id)).where(
                AuditLog.action == "attendance_session.shift_assigned"
            )
        ).scalar_one()
        == 0
    )
    assert (
        db.execute(
            select(func.count(AttendanceEvent.id)).where(
                AttendanceEvent.event_type == "shift_assigned"
            )
        ).scalar_one()
        == 0
    )


def test_manager_locking_query_emits_postgresql_for_update_and_handles_contention(
    client: TestClient, db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    from tests.conftest import TestingSessionLocal, engine

    org_a, _, token_a, _ = _onboard_two_orgs(client, db)
    org_uuid = uuid.UUID(org_a["id"])
    tz = ZoneInfo("Africa/Addis_Ababa")
    shift = _create_shift(client, token_a, "Lock Shift", "08:00:00", "16:00:00")

    emp = client.post(
        "/api/v1/employees",
        headers={"Authorization": f"Bearer {token_a}"},
        json={
            "employee_code": "LOCK-01",
            "first_name": "Kassa",
            "last_name": "Belay",
            "phone_number": "+251911000430",
            "employment_start_date": "2026-01-01",
            "pin": "5151",
        },
    ).json()
    assert (
        client.post(
            "/api/v1/shifts/assignments",
            headers={"Authorization": f"Bearer {token_a}"},
            json={
                "shift_id": shift["id"],
                "employee_id": emp["id"],
                "effective_from": "2026-01-01",
            },
        ).status_code
        == 201
    )

    ci_utc = datetime(2026, 5, 23, 7, 0, tzinfo=tz).astimezone(timezone.utc)
    ci = perform_check_in(db, organization_id=org_uuid, employee_code="LOCK-01", pin="5151", now_utc=ci_utc)

    compiled_pg_sqls: list[str] = []

    @event.listens_for(db, "do_orm_execute")
    def _capture_orm_select(orm_execute_state):
        if orm_execute_state.is_select:
            compiled = str(
                orm_execute_state.statement.compile(dialect=postgresql.dialect())
            )
            compiled_pg_sqls.append(compiled)

    try:
        r_assign = client.post(
            f"/api/v1/attendance/sessions/{ci.session_id}/assign-shift",
            headers={"Authorization": f"Bearer {token_a}"},
            json={"shift_id": shift["id"], "reason": "Verify lock SQL on assign"},
        )
        assert r_assign.status_code == 200
        assert any(
            "FROM attendance_sessions" in sql and "FOR UPDATE" in sql
            for sql in compiled_pg_sqls
        )

        compiled_pg_sqls.clear()
        r_resolve = client.post(
            f"/api/v1/attendance/sessions/{ci.session_id}/resolve",
            headers={"Authorization": f"Bearer {token_a}"},
            json={
                "check_out_at": (ci_utc + timedelta(hours=8)).isoformat(),
                "reason": "Verify lock SQL on resolve",
            },
        )
        assert r_resolve.status_code == 200
        assert any(
            "FROM attendance_sessions" in sql and "FOR UPDATE" in sql
            for sql in compiled_pg_sqls
        )
    finally:
        event.remove(db, "do_orm_execute", _capture_orm_select)

    # Real concurrent HTTP thread contention test when running against PostgreSQL
    if engine.dialect.name == "postgresql":
        import threading
        from sqlalchemy import text
        from app.core.database import get_db
        from app.main import app

        ci2 = perform_check_in(
            db,
            organization_id=org_uuid,
            employee_code="LOCK-01",
            pin="5151",
            now_utc=datetime(2026, 5, 24, 7, 0, tzinfo=tz).astimezone(timezone.utc),
        )
        # Ensure main fixture session holds no open transaction before worker connections start
        db.commit()

        observed_session_ids: list[int] = []
        observed_pg_pids: list[int] = []
        meta_lock = threading.Lock()

        def override_threaded_db():
            s = TestingSessionLocal()
            try:
                pid = int(s.execute(text("SELECT pg_backend_pid()")).scalar_one())
                with meta_lock:
                    observed_session_ids.append(id(s))
                    observed_pg_pids.append(pid)
                yield s
            finally:
                s.close()

        orig_loader = attendance_service._load_and_authorize_manager_session

        def _run_contended_operation(call_tx1, call_tx2) -> tuple[int, int]:
            observed_session_ids.clear()
            observed_pg_pids.clear()

            call_lock = threading.Lock()
            loader_calls = 0
            tx1_holding_lock = threading.Event()
            tx1_release = threading.Event()
            tx2_entering_lock = threading.Event()
            tx2_passed_lock = threading.Event()
            results: dict[str, int] = {}
            errors: list[BaseException] = []

            def _wrapped_loader(db_sess: Session, **kwargs):
                nonlocal loader_calls
                with call_lock:
                    loader_calls += 1
                    invocation = loader_calls

                if invocation == 1:
                    loaded = orig_loader(db_sess, **kwargs)
                    tx1_holding_lock.set()
                    if not tx1_release.wait(timeout=5.0):
                        raise TimeoutError("Timed out waiting to release first transaction lock")
                    return loaded
                if invocation == 2:
                    tx2_entering_lock.set()
                    loaded = orig_loader(db_sess, **kwargs)
                    tx2_passed_lock.set()
                    return loaded
                raise AssertionError(f"Unexpected _wrapped_loader invocation #{invocation}")

            def _worker1() -> None:
                try:
                    with TestClient(app) as c:
                        results["tx1"] = call_tx1(c)
                except BaseException as exc:  # pragma: no cover
                    errors.append(exc)

            def _worker2() -> None:
                try:
                    with TestClient(app) as c:
                        results["tx2"] = call_tx2(c)
                except BaseException as exc:  # pragma: no cover
                    errors.append(exc)

            with monkeypatch.context() as mp:
                mp.setattr(attendance_service, "_load_and_authorize_manager_session", _wrapped_loader)
                t1 = threading.Thread(target=_worker1, daemon=True)
                t2 = threading.Thread(target=_worker2, daemon=True)
                try:
                    t1.start()
                    assert tx1_holding_lock.wait(timeout=5.0), (
                        "Transaction 1 did not reach _load_and_authorize_manager_session or acquire FOR UPDATE lock"
                    )

                    t2.start()
                    assert tx2_entering_lock.wait(timeout=5.0), (
                        "Transaction 2 did not reach SELECT ... FOR UPDATE"
                    )
                    # Transaction 2 must remain blocked inside PostgreSQL FOR UPDATE while Transaction 1 holds the lock
                    assert not tx2_passed_lock.wait(timeout=0.35), (
                        "Transaction 2 passed SELECT ... FOR UPDATE before Transaction 1 released the row lock"
                    )
                finally:
                    tx1_release.set()

                t1.join(timeout=5.0)
                t2.join(timeout=5.0)
                assert not t1.is_alive() and not t2.is_alive(), "Worker threads did not terminate within timeout"
                assert not errors, f"Worker raised unexpected exception: {errors!r}"
                assert loader_calls == 2, f"Expected 2 loader invocations, got {loader_calls}"
                assert tx2_passed_lock.is_set(), "Transaction 2 did not resume after Transaction 1 committed"

            assert len(set(observed_session_ids)) == 2, "Expected two independent SQLAlchemy sessions"
            assert len(set(observed_pg_pids)) == 2, "Expected two independent PostgreSQL backend connections"
            return results["tx1"], results["tx2"]

        app.dependency_overrides[get_db] = override_threaded_db
        try:
            tx1_assign, tx2_assign = _run_contended_operation(
                lambda c: c.post(
                    f"/api/v1/attendance/sessions/{ci2.session_id}/assign-shift",
                    headers={"Authorization": f"Bearer {token_a}"},
                    json={"shift_id": shift["id"], "reason": "Concurrent assign 1"},
                ).status_code,
                lambda c: c.post(
                    f"/api/v1/attendance/sessions/{ci2.session_id}/assign-shift",
                    headers={"Authorization": f"Bearer {token_a}"},
                    json={"shift_id": shift["id"], "reason": "Concurrent assign 2"},
                ).status_code,
            )
            assert (tx1_assign, tx2_assign) == (200, 409)

            db.expire_all()
            sess_after_assign = db.get(AttendanceSession, ci2.session_id)
            assert sess_after_assign is not None and sess_after_assign.shift_id == uuid.UUID(shift["id"])
            assign_events = (
                db.execute(
                    select(AttendanceEvent).where(
                        AttendanceEvent.session_id == ci2.session_id,
                        AttendanceEvent.event_type == "shift_assigned",
                    )
                )
                .scalars()
                .all()
            )
            assert len(assign_events) == 1
            assert assign_events[0].metadata_json["reason"] == "Concurrent assign 1"
            all_events_after_assign = (
                db.execute(
                    select(AttendanceEvent).where(AttendanceEvent.session_id == ci2.session_id)
                )
                .scalars()
                .all()
            )
            assert len(all_events_after_assign) == 2  # check_in + 1 shift_assigned

            assign_audits = (
                db.execute(
                    select(AuditLog).where(
                        AuditLog.entity_id == str(ci2.session_id),
                        AuditLog.action == "attendance_session.shift_assigned",
                    )
                )
                .scalars()
                .all()
            )
            assert len(assign_audits) == 1
            assert assign_audits[0].reason == "Concurrent assign 1"

            checkout_iso = (
                datetime(2026, 5, 24, 15, 0, tzinfo=tz).astimezone(timezone.utc).isoformat()
            )
            tx1_resolve, tx2_resolve = _run_contended_operation(
                lambda c: c.post(
                    f"/api/v1/attendance/sessions/{ci2.session_id}/resolve",
                    headers={"Authorization": f"Bearer {token_a}"},
                    json={"check_out_at": checkout_iso, "reason": "Concurrent resolve 1"},
                ).status_code,
                lambda c: c.post(
                    f"/api/v1/attendance/sessions/{ci2.session_id}/resolve",
                    headers={"Authorization": f"Bearer {token_a}"},
                    json={"check_out_at": checkout_iso, "reason": "Concurrent resolve 2"},
                ).status_code,
            )
            assert (tx1_resolve, tx2_resolve) == (200, 409)

            db.expire_all()
            sess_after_resolve = db.get(AttendanceSession, ci2.session_id)
            assert (
                sess_after_resolve is not None
                and sess_after_resolve.is_open is False
                and sess_after_resolve.check_out_at is not None
            )
            resolve_events = (
                db.execute(
                    select(AttendanceEvent).where(
                        AttendanceEvent.session_id == ci2.session_id,
                        AttendanceEvent.event_type == "manager_resolution",
                    )
                )
                .scalars()
                .all()
            )
            assert len(resolve_events) == 1
            assert resolve_events[0].metadata_json["reason"] == "Concurrent resolve 1"
            all_events_after_resolve = (
                db.execute(
                    select(AttendanceEvent).where(AttendanceEvent.session_id == ci2.session_id)
                )
                .scalars()
                .all()
            )
            assert len(all_events_after_resolve) == 3  # check_in + shift_assigned + 1 manager_resolution

            resolve_audits = (
                db.execute(
                    select(AuditLog).where(
                        AuditLog.entity_id == str(ci2.session_id),
                        AuditLog.action == "attendance_session.resolved",
                    )
                )
                .scalars()
                .all()
            )
            assert len(resolve_audits) == 1
            assert resolve_audits[0].reason == "Concurrent resolve 1"
        finally:
            app.dependency_overrides.clear()
