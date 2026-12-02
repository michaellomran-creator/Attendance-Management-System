from datetime import date, datetime, timezone
import uuid
from zoneinfo import ZoneInfo

from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.attendance import AttendanceSession
from app.models.employee import Employee
from app.models.platform import AuditLog
from app.services.attendance_service import (
    end_employee_break,
    perform_check_in,
    perform_check_out,
    start_employee_break,
)
from tests.test_auth_and_tenancy import _onboard_two_orgs
from tests.test_phase3_employee_password import _create_shift, _register_terminal


def _create_emp(
    client: TestClient,
    token: str,
    *,
    code: str,
    department_id: str | None = None,
    pin: str = "1234",
    password: str = "StaffPass!2026",
) -> tuple[str, Employee]:
    payload: dict = {
        "employee_code": code,
        "first_name": "Test",
        "last_name": code,
        "phone_number": "+251911888999",
        "employment_start_date": "2026-01-01",
        "pin": pin,
        "password": password,
    }
    if department_id is not None:
        payload["department_id"] = department_id
    res = client.post(
        "/api/v1/employees",
        headers={"Authorization": f"Bearer {token}"},
        json=payload,
    )
    assert res.status_code == 201, res.text
    emp_id = res.json()["id"]
    return emp_id


def test_update_shift_derives_crosses_midnight_consistently(
    client: TestClient, db: Session
) -> None:
    _, _, token_a, _ = _onboard_two_orgs(client, db)

    # 1. Start as day shift (08:00 - 16:00 -> crosses_midnight=False)
    day_shift = _create_shift(client, token_a, "Rotating Unit", "08:00:00", "16:00:00")
    assert day_shift["crosses_midnight"] is False
    shift_id = day_shift["id"]

    # 2. Update to overnight (22:00 - 06:00) omitting crosses_midnight -> becomes True
    to_night = client.patch(
        f"/api/v1/shifts/{shift_id}",
        headers={"Authorization": f"Bearer {token_a}"},
        json={"start_time": "22:00:00", "end_time": "06:00:00"},
    )
    assert to_night.status_code == 200, to_night.text
    assert to_night.json()["crosses_midnight"] is True

    # 3. Partial update: shift end moves to 07:00 still overnight (07:00 <= 22:00) -> True
    still_night = client.patch(
        f"/api/v1/shifts/{shift_id}",
        headers={"Authorization": f"Bearer {token_a}"},
        json={"end_time": "07:00:00"},
    )
    assert still_night.status_code == 200
    assert still_night.json()["crosses_midnight"] is True

    # 4. Change back to day shift (08:00 - 16:00) omitting crosses_midnight -> becomes False
    to_day = client.patch(
        f"/api/v1/shifts/{shift_id}",
        headers={"Authorization": f"Bearer {token_a}"},
        json={"start_time": "08:00:00", "end_time": "16:00:00"},
    )
    assert to_day.status_code == 200, to_day.text
    assert to_day.json()["crosses_midnight"] is False

    # 5. Unrelated update preserves current crosses_midnight; explicit True preserved
    rename = client.patch(
        f"/api/v1/shifts/{shift_id}",
        headers={"Authorization": f"Bearer {token_a}"},
        json={"name": "Day Unit Alpha"},
    )
    assert rename.status_code == 200
    assert rename.json()["crosses_midnight"] is False

    explicit_override = client.patch(
        f"/api/v1/shifts/{shift_id}",
        headers={"Authorization": f"Bearer {token_a}"},
        json={"start_time": "08:00:00", "end_time": "16:00:00", "crosses_midnight": True},
    )
    assert explicit_override.status_code == 200
    assert explicit_override.json()["crosses_midnight"] is True

    # Verify audit log recorded updates
    audits = (
        db.execute(
            select(AuditLog).where(
                AuditLog.action == "shift.updated",
                AuditLog.entity_id == shift_id,
            )
        )
        .scalars()
        .all()
    )
    assert len(audits) == 5


def test_overnight_punch_before_after_midnight_early_boundary_and_next_shift(
    client: TestClient, db: Session
) -> None:
    org_a, _, token_a, _ = _onboard_two_orgs(client, db)
    org_uuid = uuid.UUID(org_a["id"])
    tz = ZoneInfo("Africa/Addis_Ababa")

    night_shift = _create_shift(client, token_a, "Night Guard", "22:00:00", "06:00:00")
    assert night_shift["crosses_midnight"] is True

    emp_23_id = _create_emp(client, token_a, code="NG-23", pin="1111")
    emp_02_id = _create_emp(client, token_a, code="NG-02", pin="2222")
    emp_07_id = _create_emp(client, token_a, code="NG-07", pin="3333")

    for eid in (emp_23_id, emp_02_id, emp_07_id):
        assert (
            client.post(
                "/api/v1/shifts/assignments",
                headers={"Authorization": f"Bearer {token_a}"},
                json={
                    "shift_id": night_shift["id"],
                    "employee_id": eid,
                    "effective_from": "2026-01-01",
                },
            ).status_code
            == 201
        )

    # 1. Punch at 23:00 on May 10 -> belongs to May 10's shift, 60m late
    ci_23 = perform_check_in(
        db,
        organization_id=org_uuid,
        employee_code="NG-23",
        pin="1111",
        now_utc=datetime(2026, 5, 10, 23, 0, tzinfo=tz).astimezone(timezone.utc),
    )
    sess_23 = db.get(AttendanceSession, ci_23.session_id)
    assert sess_23 is not None
    assert str(sess_23.shift_id) == night_shift["id"]
    assert sess_23.work_date == date(2026, 5, 10)
    assert sess_23.is_late is True and sess_23.late_minutes == 60
    assert sess_23.status == "late"

    # 2. Punch at 02:00 on May 11 -> belongs to May 10's overnight shift, 240m late
    ci_02 = perform_check_in(
        db,
        organization_id=org_uuid,
        employee_code="NG-02",
        pin="2222",
        now_utc=datetime(2026, 5, 11, 2, 0, tzinfo=tz).astimezone(timezone.utc),
    )
    sess_02 = db.get(AttendanceSession, ci_02.session_id)
    assert sess_02 is not None
    assert str(sess_02.shift_id) == night_shift["id"]
    assert sess_02.work_date == date(2026, 5, 10)
    assert sess_02.is_late is True and sess_02.late_minutes == 240
    assert sess_02.status == "late"

    # 3. Punch at 07:00 on May 11 -> NOT silently marked on_time for tonight's 22:00 shift
    ci_07 = perform_check_in(
        db,
        organization_id=org_uuid,
        employee_code="NG-07",
        pin="3333",
        now_utc=datetime(2026, 5, 11, 7, 0, tzinfo=tz).astimezone(timezone.utc),
    )
    sess_07 = db.get(AttendanceSession, ci_07.session_id)
    assert sess_07 is not None
    assert sess_07.shift_id is None
    assert sess_07.work_date == date(2026, 5, 11)
    assert sess_07.is_late is False
    assert sess_07.status == "present"

    # Close 07:00 unlinked punch and verify legitimate next-shift check-in at 22:05 works
    perform_check_out(
        db,
        organization_id=org_uuid,
        employee_code="NG-07",
        pin="3333",
        now_utc=datetime(2026, 5, 11, 9, 0, tzinfo=tz).astimezone(timezone.utc),
    )
    ci_next = perform_check_in(
        db,
        organization_id=org_uuid,
        employee_code="NG-07",
        pin="3333",
        now_utc=datetime(2026, 5, 11, 22, 5, tzinfo=tz).astimezone(timezone.utc),
    )
    sess_next = db.get(AttendanceSession, ci_next.session_id)
    assert sess_next is not None
    assert str(sess_next.shift_id) == night_shift["id"]
    assert sess_next.work_date == date(2026, 5, 11)
    assert sess_next.is_late is False
    assert sess_next.status == "on_time"


def test_portal_overnight_work_date_and_break_overtime_preserved(
    client: TestClient, db: Session
) -> None:
    org_a, _, token_a, _ = _onboard_two_orgs(client, db)
    org_uuid = uuid.UUID(org_a["id"])
    tz = ZoneInfo("Africa/Addis_Ababa")

    # Create Night Shift with explicit overtime threshold to verify break + OT behavior
    shift_res = client.post(
        "/api/v1/shifts",
        headers={"Authorization": f"Bearer {token_a}"},
        json={
            "name": "Night Ward",
            "shift_type": "night",
            "start_time": "22:00:00",
            "end_time": "06:00:00",
            "grace_period_minutes": 10,
            "expected_work_minutes": 450,
            "break_duration_minutes": 30,
            "overtime_threshold_minutes": 30,
            "policy": {
                "overtime_eligible": True,
                "overtime_requires_approval": True,
                "auto_deduct_break": False,
            },
        },
    )
    assert shift_res.status_code == 201
    night_shift = shift_res.json()
    assert night_shift["crosses_midnight"] is True

    terminal = _register_terminal(client, token_a, "Night Gate", "NIGHT-GATE-01")
    emp_id = _create_emp(
        client, token_a, code="PRT-02", pin="4444", password="PortalNight!2026"
    )
    # Assignment valid only up to May 10 (employee switches schedules on May 11)
    assert (
        client.post(
            "/api/v1/shifts/assignments",
            headers={"Authorization": f"Bearer {token_a}"},
            json={
                "shift_id": night_shift["id"],
                "employee_id": emp_id,
                "effective_from": "2026-05-01",
                "effective_to": "2026-05-10",
            },
        ).status_code
        == 201
    )

    from app.models.attendance import AttendanceTerminal
    from app.models.shift import Shift
    from app.schemas.attendance import PortalAttendanceRequest
    from app.services.attendance_service import perform_portal_attendance

    term_obj = db.get(AttendanceTerminal, uuid.UUID(terminal["id"]))
    assert term_obj is not None
    emp_obj = db.get(Employee, uuid.UUID(emp_id))
    assert emp_obj is not None

    # Portal check-in at 02:00 on May 11 -> resolves to May 10 (where assignment was valid!)
    portal_ci = perform_portal_attendance(
        db,
        action="check_in",
        payload=PortalAttendanceRequest(
            organization_slug=org_a["slug"],
            shift_id=uuid.UUID(night_shift["id"]),
            employee_code="PRT-02",
            password="PortalNight!2026",
        ),
        terminal=term_obj,
        now_utc=datetime(2026, 5, 11, 2, 0, tzinfo=tz).astimezone(timezone.utc),
    )
    sess = db.get(AttendanceSession, portal_ci.session_id)
    assert sess is not None
    assert sess.work_date == date(2026, 5, 10)
    assert sess.is_late is True and sess.late_minutes == 240

    # Verify on-time shift break + overtime still calculate identically
    emp_ot_id = _create_emp(client, token_a, code="OT-NG", pin="5555")
    assert (
        client.post(
            "/api/v1/shifts/assignments",
            headers={"Authorization": f"Bearer {token_a}"},
            json={
                "shift_id": night_shift["id"],
                "employee_id": emp_ot_id,
                "effective_from": "2026-01-01",
            },
        ).status_code
        == 201
    )
    emp_ot_obj = db.get(Employee, uuid.UUID(emp_ot_id))
    assert emp_ot_obj is not None
    ci_ot = perform_check_in(
        db,
        organization_id=org_uuid,
        employee_code="OT-NG",
        pin="5555",
        now_utc=datetime(2026, 5, 10, 22, 5, tzinfo=tz).astimezone(timezone.utc),
    )
    start_employee_break(
        db,
        organization_id=org_uuid,
        employee=emp_ot_obj,
        now_utc=datetime(2026, 5, 11, 1, 0, tzinfo=tz).astimezone(timezone.utc),
    )
    end_employee_break(
        db,
        organization_id=org_uuid,
        employee=emp_ot_obj,
        now_utc=datetime(2026, 5, 11, 1, 30, tzinfo=tz).astimezone(timezone.utc),
    )
    co_ot = perform_check_out(
        db,
        organization_id=org_uuid,
        employee_code="OT-NG",
        pin="5555",
        now_utc=datetime(2026, 5, 11, 7, 0, tzinfo=tz).astimezone(timezone.utc),
    )
    sess_ot = db.get(AttendanceSession, co_ot.session_id)
    assert sess_ot is not None
    assert sess_ot.gross_minutes == 535
    assert sess_ot.break_minutes == 30
    assert sess_ot.net_minutes == 505
    assert sess_ot.overtime_minutes == 55
    assert sess_ot.overtime_approved is False
    assert sess_ot.status == "overtime"


def test_multiple_shifts_and_adjacent_shift_boundaries(
    client: TestClient, db: Session
) -> None:
    org_a, _, token_a, _ = _onboard_two_orgs(client, db)
    org_uuid = uuid.UUID(org_a["id"])
    tz = ZoneInfo("Africa/Addis_Ababa")

    dept_res = client.post(
        "/api/v1/organizations/departments",
        headers={"Authorization": f"Bearer {token_a}"},
        json={"name": "Operations", "code": "OPS"},
    )
    assert dept_res.status_code == 201
    dept_id = dept_res.json()["id"]

    night_shift = _create_shift(client, token_a, "Night 22-06", "22:00:00", "06:00:00")
    morning_shift = _create_shift(client, token_a, "Morning 06-14", "06:00:00", "14:00:00")

    # Case 1: Schedule transition at May 11 (Night ended May 10, Morning starts May 11)
    emp_adj_a = _create_emp(client, token_a, code="ADJ-A", pin="6661")
    emp_adj_b = _create_emp(client, token_a, code="ADJ-B", pin="6662")
    for eid in (emp_adj_a, emp_adj_b):
        assert (
            client.post(
                "/api/v1/shifts/assignments",
                headers={"Authorization": f"Bearer {token_a}"},
                json={
                    "shift_id": night_shift["id"],
                    "employee_id": eid,
                    "effective_from": "2026-05-01",
                    "effective_to": "2026-05-10",
                },
            ).status_code
            == 201
        )
        assert (
            client.post(
                "/api/v1/shifts/assignments",
                headers={"Authorization": f"Bearer {token_a}"},
                json={
                    "shift_id": morning_shift["id"],
                    "employee_id": eid,
                    "effective_from": "2026-05-11",
                },
            ).status_code
            == 201
        )

    # Punch at 05:55 on May 11 -> still in Night 22-06 (work_date=May 10), not Morning 06-14
    ci_555 = perform_check_in(
        db,
        organization_id=org_uuid,
        employee_code="ADJ-A",
        pin="6661",
        now_utc=datetime(2026, 5, 11, 5, 55, tzinfo=tz).astimezone(timezone.utc),
    )
    sess_555 = db.get(AttendanceSession, ci_555.session_id)
    assert sess_555 is not None
    assert str(sess_555.shift_id) == night_shift["id"]
    assert sess_555.work_date == date(2026, 5, 10)
    assert sess_555.status == "late"

    # Punch at exact boundary 06:00 on May 11 -> Morning 06-14 (work_date=May 11, on_time)
    ci_600 = perform_check_in(
        db,
        organization_id=org_uuid,
        employee_code="ADJ-B",
        pin="6662",
        now_utc=datetime(2026, 5, 11, 6, 0, tzinfo=tz).astimezone(timezone.utc),
    )
    sess_600 = db.get(AttendanceSession, ci_600.session_id)
    assert sess_600 is not None
    assert str(sess_600.shift_id) == morning_shift["id"]
    assert sess_600.work_date == date(2026, 5, 11)
    assert sess_600.is_late is False
    assert sess_600.status == "on_time"

    # Case 2: Multiple overlapping shifts (dept Morning 06-14 + individual temporary Night 22-06)
    emp_multi = _create_emp(
        client, token_a, code="MULTI-1", department_id=dept_id, pin="7777"
    )
    assert (
        client.post(
            "/api/v1/shifts/assignments",
            headers={"Authorization": f"Bearer {token_a}"},
            json={
                "shift_id": morning_shift["id"],
                "department_id": dept_id,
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
                "shift_id": night_shift["id"],
                "employee_id": emp_multi,
                "effective_from": "2026-01-01",
                "is_temporary": True,
            },
        ).status_code
        == 201
    )

    # Punch during morning shift (06:05) -> selects Morning 06-14 even though temp Night sorts first
    ci_m = perform_check_in(
        db,
        organization_id=org_uuid,
        employee_code="MULTI-1",
        pin="7777",
        now_utc=datetime(2026, 5, 12, 6, 5, tzinfo=tz).astimezone(timezone.utc),
    )
    sess_m = db.get(AttendanceSession, ci_m.session_id)
    assert sess_m is not None
    assert str(sess_m.shift_id) == morning_shift["id"]
    assert sess_m.status == "on_time"

    perform_check_out(
        db,
        organization_id=org_uuid,
        employee_code="MULTI-1",
        pin="7777",
        now_utc=datetime(2026, 5, 12, 14, 0, tzinfo=tz).astimezone(timezone.utc),
    )

    # Same employee punches during night shift (22:05) -> selects Night 22-06
    ci_n = perform_check_in(
        db,
        organization_id=org_uuid,
        employee_code="MULTI-1",
        pin="7777",
        now_utc=datetime(2026, 5, 12, 22, 5, tzinfo=tz).astimezone(timezone.utc),
    )
    sess_n = db.get(AttendanceSession, ci_n.session_id)
    assert sess_n is not None
    assert str(sess_n.shift_id) == night_shift["id"]
    assert sess_n.work_date == date(2026, 5, 12)
    assert sess_n.status == "on_time"
