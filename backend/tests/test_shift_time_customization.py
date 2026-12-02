from datetime import date, datetime, timezone
import uuid
from zoneinfo import ZoneInfo

from fastapi.testclient import TestClient
import pytest
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.v1.shifts import _handle_shift_name_conflict, _is_duplicate_shift_name_error
from app.models.attendance import AttendanceSession
from app.models.platform import AuditLog
from app.models.shift import Shift, ShiftAssignment, ShiftPolicy
from app.services.attendance_service import (
    perform_check_in,
    perform_check_out,
    resolve_employee_shift_for_punch,
)
from tests.test_auth_and_tenancy import _login, _onboard_two_orgs


def test_create_and_edit_shift_custom_times_and_overnight_derivation(
    client: TestClient, db: Session
) -> None:
    _, _, token_a, _ = _onboard_two_orgs(client, db)
    headers_a = {"Authorization": f"Bearer {token_a}"}

    # 1. Create shift with custom 24-hour daytime times
    create_res = client.post(
        "/api/v1/shifts",
        headers=headers_a,
        json={
            "name": "Early Opening",
            "shift_type": "custom",
            "start_time": "06:30:00",
            "end_time": "14:45:00",
            "grace_period_minutes": 10,
            "expected_work_minutes": 495,
        },
    )
    assert create_res.status_code == 201, create_res.text
    created = create_res.json()
    assert created["name"] == "Early Opening"
    assert created["start_time"] == "06:30:00"
    assert created["end_time"] == "14:45:00"
    assert created["crosses_midnight"] is False

    # 2. Create overnight shift (22:00 -> 06:00) even if crosses_midnight is omitted/false -> derived True
    night_res = client.post(
        "/api/v1/shifts",
        headers=headers_a,
        json={
            "name": "Security Night",
            "shift_type": "night",
            "start_time": "22:00:00",
            "end_time": "06:00:00",
            "crosses_midnight": False,
        },
    )
    assert night_res.status_code == 201, night_res.text
    assert night_res.json()["crosses_midnight"] is True

    # 3. Validation guards: identical start/end -> 422; short/blank name -> 422; duplicate name -> 409
    same_times = client.post(
        "/api/v1/shifts",
        headers=headers_a,
        json={
            "name": "Bad Zero Shift",
            "shift_type": "custom",
            "start_time": "08:00:00",
            "end_time": "08:00:00",
        },
    )
    assert same_times.status_code == 422

    blank_name = client.post(
        "/api/v1/shifts",
        headers=headers_a,
        json={
            "name": "   ",
            "shift_type": "custom",
            "start_time": "08:00:00",
            "end_time": "16:00:00",
        },
    )
    assert blank_name.status_code == 422

    dup_name = client.post(
        "/api/v1/shifts",
        headers=headers_a,
        json={
            "name": "Early Opening",
            "shift_type": "morning",
            "start_time": "08:00:00",
            "end_time": "16:00:00",
        },
    )
    assert dup_name.status_code == 409

    # 4. Edit shift name and times to overnight (23:15 -> 07:15) and verify persistence via GET
    edit_overnight = client.patch(
        f"/api/v1/shifts/{created['id']}",
        headers=headers_a,
        json={
            "name": "Late Operations",
            "start_time": "23:15:00",
            "end_time": "07:15:00",
        },
    )
    assert edit_overnight.status_code == 200, edit_overnight.text
    assert edit_overnight.json()["name"] == "Late Operations"
    assert edit_overnight.json()["start_time"] == "23:15:00"
    assert edit_overnight.json()["end_time"] == "07:15:00"
    assert edit_overnight.json()["crosses_midnight"] is True

    listed = client.get("/api/v1/shifts", headers=headers_a)
    assert listed.status_code == 200
    fetched = next(s for s in listed.json() if s["id"] == created["id"])
    assert fetched["name"] == "Late Operations"
    assert fetched["start_time"] == "23:15:00"
    assert fetched["end_time"] == "07:15:00"
    assert fetched["crosses_midnight"] is True

    # 5. Partial edit turning end_time equal to start_time -> 422, original preserved
    bad_partial = client.patch(
        f"/api/v1/shifts/{created['id']}",
        headers=headers_a,
        json={"end_time": "23:15:00"},
    )
    assert bad_partial.status_code == 422

    # 6. Edit back to daytime (09:30 -> 18:00) clears crosses_midnight to False
    edit_day = client.patch(
        f"/api/v1/shifts/{created['id']}",
        headers=headers_a,
        json={
            "name": "Midday Operations",
            "start_time": "09:30:00",
            "end_time": "18:00:00",
        },
    )
    assert edit_day.status_code == 200, edit_day.text
    assert edit_day.json()["crosses_midnight"] is False

    audit = (
        db.execute(
            select(AuditLog)
            .where(
                AuditLog.action == "shift.updated",
                AuditLog.entity_id == created["id"],
            )
            .order_by(AuditLog.created_at.desc())
        )
        .scalars()
        .first()
    )
    assert audit is not None
    assert audit.metadata_json["start_time"] == "09:30"
    assert audit.metadata_json["end_time"] == "18:00"


def test_shift_customization_tenant_isolation_permissions_and_attendance_resolution(
    client: TestClient, db: Session
) -> None:
    org_a, _, token_a, token_b = _onboard_two_orgs(client, db)
    org_uuid = uuid.UUID(org_a["id"])
    tz = ZoneInfo("Africa/Addis_Ababa")
    headers_a = {"Authorization": f"Bearer {token_a}"}
    headers_b = {"Authorization": f"Bearer {token_b}"}

    # Department + Shift + Employee with user account (role=employee)
    dept_res = client.post(
        "/api/v1/organizations/departments",
        headers=headers_a,
        json={"name": "Support", "code": "SUP"},
    )
    assert dept_res.status_code == 201
    dept_id = dept_res.json()["id"]

    shift_res = client.post(
        "/api/v1/shifts",
        headers=headers_a,
        json={
            "name": "Support Window",
            "shift_type": "morning",
            "start_time": "08:00:00",
            "end_time": "16:00:00",
            "grace_period_minutes": 10,
            "expected_work_minutes": 480,
            "break_duration_minutes": 0,
        },
    )
    assert shift_res.status_code == 201
    shift_id = shift_res.json()["id"]

    emp_res = client.post(
        "/api/v1/employees",
        headers=headers_a,
        json={
            "employee_code": "SUP-01",
            "first_name": "Meron",
            "last_name": "Abebe",
            "email": "meron.sup@alpha.example.com",
            "phone_number": "+251911777888",
            "department_id": dept_id,
            "employment_start_date": "2026-01-01",
            "pin": "3456",
            "create_user_account": True,
            "user_password": "EmployeeSup!2026",
        },
    )
    assert emp_res.status_code == 201
    emp_id = emp_res.json()["id"]
    emp_token = _login(client, "meron.sup@alpha.example.com", "EmployeeSup!2026")

    # Assign shift both to employee and department
    assign_emp = client.post(
        "/api/v1/shifts/assignments",
        headers=headers_a,
        json={
            "shift_id": shift_id,
            "employee_id": emp_id,
            "effective_from": "2026-01-01",
        },
    )
    assert assign_emp.status_code == 201

    assign_dept = client.post(
        "/api/v1/shifts/assignments",
        headers=headers_a,
        json={
            "shift_id": shift_id,
            "department_id": dept_id,
            "effective_from": "2026-01-01",
        },
    )
    assert assign_dept.status_code == 201

    # Record historical attendance under original 08:00-16:00 schedule (on time at 08:05)
    hist_ci = perform_check_in(
        db,
        organization_id=org_uuid,
        employee_code="SUP-01",
        pin="3456",
        now_utc=datetime(2026, 6, 1, 8, 5, tzinfo=tz).astimezone(timezone.utc),
    )
    assert hist_ci.status == "on_time"
    perform_check_out(
        db,
        organization_id=org_uuid,
        employee_code="SUP-01",
        pin="3456",
        now_utc=datetime(2026, 6, 1, 16, 5, tzinfo=tz).astimezone(timezone.utc),
    )

    # Tenant isolation & RBAC checks:
    # 1. Org B admin cannot edit Org A shift -> 404
    cross_edit = client.patch(
        f"/api/v1/shifts/{shift_id}",
        headers=headers_b,
        json={"start_time": "10:00:00", "end_time": "18:00:00"},
    )
    assert cross_edit.status_code == 404

    # 2. Ordinary employee cannot create or edit shifts -> 403
    emp_create = client.post(
        "/api/v1/shifts",
        headers={"Authorization": f"Bearer {emp_token}"},
        json={
            "name": "Unauthorized Shift",
            "shift_type": "custom",
            "start_time": "09:00:00",
            "end_time": "17:00:00",
        },
    )
    assert emp_create.status_code == 403

    emp_edit = client.patch(
        f"/api/v1/shifts/{shift_id}",
        headers={"Authorization": f"Bearer {emp_token}"},
        json={"start_time": "10:00:00", "end_time": "18:00:00"},
    )
    assert emp_edit.status_code == 403

    # 3. Org Admin edits shift to overnight 21:30 -> 05:30
    edit_res = client.patch(
        f"/api/v1/shifts/{shift_id}",
        headers=headers_a,
        json={
            "name": "Support Night Shift",
            "shift_type": "night",
            "start_time": "21:30:00",
            "end_time": "05:30:00",
        },
    )
    assert edit_res.status_code == 200, edit_res.text
    assert edit_res.json()["crosses_midnight"] is True

    # Existing employee & department assignments remain intact
    assignments = client.get("/api/v1/shifts/assignments", headers=headers_a)
    assert assignments.status_code == 200
    assert len(assignments.json()) == 2
    assert all(a["shift_id"] == shift_id for a in assignments.json())
    assert all(a["shift_name"] == "Support Night Shift" for a in assignments.json())

    db_assignments = (
        db.execute(select(ShiftAssignment).where(ShiftAssignment.shift_id == uuid.UUID(shift_id)))
        .scalars()
        .all()
    )
    assert len(db_assignments) == 2

    # Historical attendance record from June 1 was not rewritten
    hist_session = db.get(AttendanceSession, hist_ci.session_id)
    assert hist_session is not None and hist_session.is_late is False and hist_session.status == "present"

    # Subsequent attendance shift resolution & lateness use updated overnight times (21:30 -> 05:30)!
    from app.models.employee import Employee

    emp_obj = db.get(Employee, uuid.UUID(emp_id))
    assert emp_obj is not None
    # Punch at 01:00 AM local on June 3 belongs to June 2's updated 21:30->05:30 overnight shift
    after_mid_utc = datetime(2026, 6, 3, 1, 0, tzinfo=tz).astimezone(timezone.utc)
    resolved_shift, resolved_work_date = resolve_employee_shift_for_punch(
        db,
        organization_id=org_uuid,
        employee=emp_obj,
        now_utc=after_mid_utc,
        tz=tz,
    )
    assert resolved_shift is not None and str(resolved_shift.id) == shift_id
    assert resolved_work_date == date(2026, 6, 2)

    ci_updated = perform_check_in(
        db,
        organization_id=org_uuid,
        employee_code="SUP-01",
        pin="3456",
        now_utc=after_mid_utc,
    )
    assert ci_updated.status == "late"
    new_session = db.get(AttendanceSession, ci_updated.session_id)
    assert new_session is not None
    assert new_session.work_date == date(2026, 6, 2)
    assert new_session.shift_id == uuid.UUID(shift_id)
    # 21:30 to 01:00 = 210 minutes late
    assert new_session.late_minutes == 210


def test_duplicate_shift_name_integrity_error_rollback_and_conflict(
    client: TestClient, db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    _, _, token_a, _ = _onboard_two_orgs(client, db)
    headers_a = {"Authorization": f"Bearer {token_a}"}

    shift_a = client.post(
        "/api/v1/shifts",
        headers=headers_a,
        json={
            "name": "Shift Alpha",
            "shift_type": "morning",
            "start_time": "08:00:00",
            "end_time": "16:00:00",
        },
    ).json()
    shift_b = client.post(
        "/api/v1/shifts",
        headers=headers_a,
        json={
            "name": "Shift Beta",
            "shift_type": "afternoon",
            "start_time": "14:00:00",
            "end_time": "22:00:00",
        },
    ).json()

    pre_shift_count = db.execute(select(func.count(Shift.id))).scalar_one()
    pre_policy_count = db.execute(select(func.count(ShiftPolicy.id))).scalar_one()
    pre_audit_count = db.execute(select(func.count(AuditLog.id))).scalar_one()

    class _EmptyScalarResult:
        def scalars(self):
            return self

        def first(self):
            return None

    orig_execute = db.execute

    def _bypass_precheck_execute(stmt, *args, **kwargs):
        sql_text = str(stmt)
        if "FROM shifts" in sql_text and "shifts.name =" in sql_text:
            return _EmptyScalarResult()
        return orig_execute(stmt, *args, **kwargs)

    # 1. Real DB unique constraint violation on POST /shifts (simulating concurrent race past pre-check)
    with monkeypatch.context() as mp:
        mp.setattr(db, "execute", _bypass_precheck_execute)
        race_create = client.post(
            "/api/v1/shifts",
            headers=headers_a,
            json={
                "name": "Shift Alpha",
                "shift_type": "custom",
                "start_time": "09:00:00",
                "end_time": "17:00:00",
            },
        )
    assert race_create.status_code == 409
    assert race_create.json()["detail"] == "A shift with this name already exists in your organization."
    assert "sqlite" not in race_create.text.lower()
    assert "shifts.organization_id" not in race_create.text.lower()

    db.expire_all()
    assert db.execute(select(func.count(Shift.id))).scalar_one() == pre_shift_count
    assert db.execute(select(func.count(ShiftPolicy.id))).scalar_one() == pre_policy_count
    assert db.execute(select(func.count(AuditLog.id))).scalar_one() == pre_audit_count

    # 2. Real DB unique constraint violation on PATCH /shifts/{id}
    with monkeypatch.context() as mp:
        mp.setattr(db, "execute", _bypass_precheck_execute)
        race_update = client.patch(
            f"/api/v1/shifts/{shift_b['id']}",
            headers=headers_a,
            json={
                "name": "Shift Alpha",
                "start_time": "10:00:00",
                "end_time": "18:00:00",
            },
        )
    assert race_update.status_code == 409
    assert race_update.json()["detail"] == "A shift with this name already exists in your organization."
    assert "sqlite" not in race_update.text.lower()

    db.expire_all()
    persisted_b = db.get(Shift, uuid.UUID(shift_b["id"]))
    assert persisted_b is not None
    assert persisted_b.name == "Shift Beta"
    assert persisted_b.start_time.strftime("%H:%M") == "14:00"
    assert db.execute(select(func.count(AuditLog.id))).scalar_one() == pre_audit_count

    # 3. Simulated PostgreSQL uq_shift_org_name IntegrityError on commit hides DB details and rolls back
    class _FakeDiag:
        def __init__(self, constraint_name: str) -> None:
            self.constraint_name = constraint_name

    class _FakePsycopgError(Exception):
        def __init__(self, constraint_name: str, msg: str) -> None:
            super().__init__(msg)
            self.diag = _FakeDiag(constraint_name)

    pg_dup_exc = IntegrityError(
        "INSERT INTO shifts ...",
        {"name": "Unique Race"},
        _FakePsycopgError(
            "uq_shift_org_name",
            'duplicate key value violates unique constraint "uq_shift_org_name" DETAIL: Key=(org, name)',
        ),
    )
    assert _is_duplicate_shift_name_error(pg_dup_exc) is True

    with monkeypatch.context() as mp:
        def _raise_pg_dup():
            raise pg_dup_exc

        mp.setattr(db, "commit", _raise_pg_dup)
        pg_race = client.post(
            "/api/v1/shifts",
            headers=headers_a,
            json={
                "name": "Unique Race",
                "shift_type": "custom",
                "start_time": "09:00:00",
                "end_time": "17:00:00",
            },
        )
    assert pg_race.status_code == 409
    assert pg_race.json()["detail"] == "A shift with this name already exists in your organization."
    assert "uq_shift_org_name" not in pg_race.text
    assert "DETAIL:" not in pg_race.text

    # 4. Unrelated IntegrityError is rolled back cleanly and re-raised (not swallowed as duplicate name)
    unrelated_exc = IntegrityError(
        "INSERT INTO shifts ...",
        {},
        _FakePsycopgError("ck_unrelated_constraint", "check constraint failed"),
    )
    assert _is_duplicate_shift_name_error(unrelated_exc) is False

    rollback_called = False
    orig_rollback = db.rollback

    def _track_rollback():
        nonlocal rollback_called
        rollback_called = True
        return orig_rollback()

    with monkeypatch.context() as mp:
        mp.setattr(db, "rollback", _track_rollback)

        def _raise_unrelated():
            raise unrelated_exc

        mp.setattr(db, "commit", _raise_unrelated)
        with pytest.raises(IntegrityError):
            with _handle_shift_name_conflict(db):
                pass
    assert rollback_called is True
