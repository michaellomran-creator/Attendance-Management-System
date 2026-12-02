from datetime import date, datetime, timedelta, timezone
import uuid

from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import settings
from app.models.attendance import (
    AttendanceEvent,
    AttendanceSession,
    AttendanceSummary,
    BreakRecord,
)
from app.models.employee import Employee
from app.models.organization import Organization
from app.models.platform import AuditLog
from app.models.requests import AttendanceCorrectionRequest
from app.services.attendance_service import (
    _as_utc,
    end_employee_break,
    perform_check_in,
    perform_check_out,
    start_employee_break,
)
from tests.test_auth_and_tenancy import _login, _onboard_two_orgs


def _onboard_payload(name: str, email: str, timezone_val: str | None = "DEFAULT") -> dict:
    payload: dict = {
        "name": name,
        "organization_type": "hotel",
        "contact_person": "Contact Person",
        "business_email": f"biz-{email}",
        "phone_number": "+251911000123",
        "country": "Ethiopia",
        "admin_full_name": "Org Admin",
        "admin_email": email,
        "admin_password": "StrongPassword!2026",
    }
    if timezone_val != "DEFAULT":
        payload["timezone"] = timezone_val
    return payload


def _create_employee(
    client: TestClient,
    token: str,
    *,
    code: str,
    email: str,
    password: str = "EmpPass!2026",
    pin: str = "1234",
) -> tuple[str, str]:
    emp_res = client.post(
        "/api/v1/employees",
        headers={"Authorization": f"Bearer {token}"},
        json={
            "employee_code": code,
            "first_name": "Test",
            "last_name": code,
            "email": email,
            "phone_number": "+251911777888",
            "employment_start_date": "2026-01-01",
            "pin": pin,
            "create_user_account": True,
            "user_password": password,
        },
    )
    assert emp_res.status_code == 201, emp_res.text
    emp_token = _login(client, email, password)
    return emp_res.json()["id"], emp_token


def test_onboarding_timezone_validation_and_persistence(
    client: TestClient, db: Session
) -> None:
    platform_token = _login(
        client, settings.PLATFORM_ADMIN_EMAIL, settings.PLATFORM_ADMIN_PASSWORD
    )

    for bad_tz in ("Mars/Phobos", "EST+5", "", "   "):
        res = client.post(
            "/api/v1/platform/organizations",
            headers={"Authorization": f"Bearer {platform_token}"},
            json=_onboard_payload(
                f"Bad TZ {bad_tz}", f"bad-{abs(hash(bad_tz))}@example.com", bad_tz
            ),
        )
        assert res.status_code == 422, f"Expected 422 for {bad_tz!r}, got {res.status_code}: {res.text}"

    # Verify no invalid organization was persisted
    bad_orgs = (
        db.execute(
            select(Organization).where(
                Organization.timezone.in_(["Mars/Phobos", "EST+5", "", "   "])
            )
        )
        .scalars()
        .all()
    )
    assert bad_orgs == []

    # Valid IANA timezone persisted cleanly
    uk_res = client.post(
        "/api/v1/platform/organizations",
        headers={"Authorization": f"Bearer {platform_token}"},
        json=_onboard_payload(
            "London Boutique Hotel", "ukadmin@example.com", "  Europe/London  "
        ),
    )
    assert uk_res.status_code == 201, uk_res.text
    assert uk_res.json()["timezone"] == "Europe/London"

    # Default Africa/Addis_Ababa preserved when timezone omitted
    default_res = client.post(
        "/api/v1/platform/organizations",
        headers={"Authorization": f"Bearer {platform_token}"},
        json=_onboard_payload("Addis Hotel", "etadmin@example.com", "DEFAULT"),
    )
    assert default_res.status_code == 201, default_res.text
    assert default_res.json()["timezone"] == "Africa/Addis_Ababa"


def test_dashboard_metrics_handles_invalid_legacy_timezone_safely(
    client: TestClient, db: Session
) -> None:
    org_a, _, token_a, _ = _onboard_two_orgs(client, db)
    org_obj = db.get(Organization, uuid.UUID(org_a["id"]))
    assert org_obj is not None
    org_obj.timezone = "Invalid/Legacy_Zone"
    db.commit()

    res = client.get(
        "/api/v1/attendance/dashboard",
        headers={"Authorization": f"Bearer {token_a}"},
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert "total_active_employees" in body
    assert "daily_trend" in body and len(body["daily_trend"]) == 7


def test_correction_rejects_naive_and_invalid_order_and_normalizes_offsets(
    client: TestClient, db: Session
) -> None:
    org_a, _, token_a, _ = _onboard_two_orgs(client, db)
    emp_id, emp_token = _create_employee(
        client, token_a, code="TZ-01", email="tz01@alpha.example.com"
    )

    # 1. Naive timestamps rejected with 422
    naive_res = client.post(
        "/api/v1/corrections",
        headers={"Authorization": f"Bearer {emp_token}"},
        json={
            "target_date": "2026-05-10",
            "correction_type": "missed_check_in",
            "requested_check_in_at": "2026-05-10T08:00:00",
            "reason": "Forgot morning punch",
        },
    )
    assert naive_res.status_code == 422, naive_res.text

    # 2. Check-out earlier than check-in in payload rejected with 422
    reversed_res = client.post(
        "/api/v1/corrections",
        headers={"Authorization": f"Bearer {emp_token}"},
        json={
            "target_date": "2026-05-10",
            "correction_type": "missed_check_in",
            "requested_check_in_at": "2026-05-10T10:00:00Z",
            "requested_check_out_at": "2026-05-10T09:00:00Z",
            "reason": "Backwards timestamps",
        },
    )
    assert reversed_res.status_code == 422, reversed_res.text

    # 3. Existing open session: submitting checkout earlier than session check_in_at -> 422
    check_in_utc = datetime(2026, 5, 10, 8, 0, tzinfo=timezone.utc)
    ci = perform_check_in(
        db,
        organization_id=uuid.UUID(org_a["id"]),
        employee_code="TZ-01",
        pin="1234",
        now_utc=check_in_utc,
    )
    bad_session_out = client.post(
        "/api/v1/corrections",
        headers={"Authorization": f"Bearer {emp_token}"},
        json={
            "target_date": "2026-05-10",
            "session_id": str(ci.session_id),
            "correction_type": "missed_check_out",
            "requested_check_out_at": "2026-05-10T07:30:00Z",
            "reason": "Earlier than check-in",
        },
    )
    assert bad_session_out.status_code == 422, bad_session_out.text

    # 4. Mixed offsets (+03:00 check-in = 08:00Z, -04:00 check-out = 16:00Z -> 480m)
    mixed_res = client.post(
        "/api/v1/corrections",
        headers={"Authorization": f"Bearer {emp_token}"},
        json={
            "target_date": "2026-05-11",
            "correction_type": "missed_check_in",
            "requested_check_in_at": "2026-05-11T11:00:00+03:00",
            "requested_check_out_at": "2026-05-11T12:00:00-04:00",
            "reason": "Worked across shifts",
        },
    )
    assert mixed_res.status_code == 201, mixed_res.text
    approve_mixed = client.patch(
        f"/api/v1/corrections/{mixed_res.json()['id']}/review",
        headers={"Authorization": f"Bearer {token_a}"},
        json={"status": "approved", "reviewer_comment": "Approved"},
    )
    assert approve_mixed.status_code == 200, approve_mixed.text

    created_session = db.execute(
        select(AttendanceSession).where(
            AttendanceSession.employee_id == uuid.UUID(emp_id),
            AttendanceSession.work_date == date(2026, 5, 11),
        )
    ).scalar_one()
    assert created_session.gross_minutes == 480
    assert created_session.net_minutes == 480
    assert _as_utc(created_session.check_in_at) == datetime(
        2026, 5, 11, 8, 0, tzinfo=timezone.utc
    )
    assert created_session.check_out_at is not None
    assert _as_utc(created_session.check_out_at) == datetime(
        2026, 5, 11, 16, 0, tzinfo=timezone.utc
    )


def test_sqlite_correction_approval_and_no_partial_mutation_on_invalid_approval(
    client: TestClient, db: Session
) -> None:
    org_a, _, token_a, token_b = _onboard_two_orgs(client, db)
    emp_id, emp_token = _create_employee(
        client, token_a, code="SQ-01", email="sq01@alpha.example.com"
    )
    emp_uuid = uuid.UUID(emp_id)
    org_uuid = uuid.UUID(org_a["id"])

    # Open session created via check-in (SQLite reads check_in_at back naive)
    ci = perform_check_in(
        db,
        organization_id=org_uuid,
        employee_code="SQ-01",
        pin="1234",
        now_utc=datetime(2026, 5, 12, 8, 0, tzinfo=timezone.utc),
    )

    # Pre-insert an invalid legacy correction (requested_check_out_at < session.check_in_at)
    bad_req = AttendanceCorrectionRequest(
        organization_id=org_uuid,
        employee_id=emp_uuid,
        session_id=ci.session_id,
        target_date=date(2026, 5, 12),
        correction_type="missed_check_out",
        requested_check_out_at=datetime(2026, 5, 12, 7, 0, tzinfo=timezone.utc),
        original_snapshot={"status": "present"},
        reason="Corrupted legacy request",
        status="pending",
    )
    db.add(bad_req)
    db.commit()

    bad_approve = client.patch(
        f"/api/v1/corrections/{bad_req.id}/review",
        headers={"Authorization": f"Bearer {token_a}"},
        json={"status": "approved", "reviewer_comment": "Should fail"},
    )
    assert bad_approve.status_code == 422, bad_approve.text

    # Confirm zero partial modifications occurred
    db.expire_all()
    unchanged_req = db.get(AttendanceCorrectionRequest, bad_req.id)
    unchanged_session = db.get(AttendanceSession, ci.session_id)
    assert unchanged_req is not None and unchanged_req.status == "pending"
    assert unchanged_req.reviewed_at is None
    assert unchanged_session is not None
    assert unchanged_session.is_open is True
    assert unchanged_session.check_out_at is None
    assert unchanged_session.gross_minutes == 0

    # Cross-tenant approval still returns 404
    cross_tenant = client.patch(
        f"/api/v1/corrections/{bad_req.id}/review",
        headers={"Authorization": f"Bearer {token_b}"},
        json={"status": "approved"},
    )
    assert cross_tenant.status_code == 404

    # Valid missed_check_out approval on SQLite succeeds cleanly without naive/aware TypeError
    corr_res = client.post(
        "/api/v1/corrections",
        headers={"Authorization": f"Bearer {emp_token}"},
        json={
            "target_date": "2026-05-12",
            "session_id": str(ci.session_id),
            "correction_type": "missed_check_out",
            "requested_check_out_at": "2026-05-12T16:15:00Z",
            "reason": "Forgot evening punch",
        },
    )
    assert corr_res.status_code == 201, corr_res.text
    ok_approve = client.patch(
        f"/api/v1/corrections/{corr_res.json()['id']}/review",
        headers={"Authorization": f"Bearer {token_a}"},
        json={"status": "approved", "reviewer_comment": "Verified"},
    )
    assert ok_approve.status_code == 200, ok_approve.text

    db.expire_all()
    closed_session = db.get(AttendanceSession, ci.session_id)
    assert closed_session is not None
    assert closed_session.is_open is False
    assert closed_session.gross_minutes == 495
    assert closed_session.net_minutes == 495

    audit = db.execute(
        select(AuditLog).where(
            AuditLog.action == "attendance_correction.approved",
            AuditLog.entity_id == corr_res.json()["id"],
        )
    ).scalar_one_or_none()
    assert audit is not None


def test_correction_recalculation_matches_normal_attendance_break_lateness_and_overtime(
    client: TestClient, db: Session
) -> None:
    org_a, _, token_a, _ = _onboard_two_orgs(client, db)
    org_uuid = uuid.UUID(org_a["id"])

    # Shift: 08:00 - 16:00 Africa/Addis_Ababa (05:00Z - 13:00Z), 450 expected net with 30m auto-deduct break
    shift_res = client.post(
        "/api/v1/shifts",
        headers={"Authorization": f"Bearer {token_a}"},
        json={
            "name": "Day Standard",
            "shift_type": "morning",
            "start_time": "08:00:00",
            "end_time": "16:00:00",
            "grace_period_minutes": 10,
            "expected_work_minutes": 450,
            "break_duration_minutes": 30,
            "overtime_threshold_minutes": 30,
            "policy": {
                "overtime_eligible": True,
                "overtime_requires_approval": True,
                "auto_deduct_break": True,
            },
        },
    )
    assert shift_res.status_code == 201, shift_res.text
    shift_id = shift_res.json()["id"]

    normal_id, _ = _create_employee(
        client, token_a, code="CMP-NORM", email="norm@alpha.example.com"
    )
    corr_emp_id, corr_emp_token = _create_employee(
        client, token_a, code="CMP-CORR", email="corr@alpha.example.com"
    )

    for eid in (normal_id, corr_emp_id):
        assign = client.post(
            "/api/v1/shifts/assignments",
            headers={"Authorization": f"Bearer {token_a}"},
            json={
                "shift_id": shift_id,
                "employee_id": eid,
                "effective_from": "2026-01-01",
            },
        )
        assert assign.status_code == 201

    # Scenario A: 08:25 local check-in (25m late > 10m grace), 17:00 local check-out -> 515m gross - 30m break = 485m net, 35m OT (> 450+30)
    ci_utc = datetime(2026, 5, 13, 5, 25, tzinfo=timezone.utc)   # 08:25 Africa/Addis_Ababa
    co_utc = datetime(2026, 5, 13, 14, 0, tzinfo=timezone.utc)   # 17:00 Africa/Addis_Ababa

    # Normal check-in & check-out
    norm_ci = perform_check_in(
        db, organization_id=org_uuid, employee_code="CMP-NORM", pin="1234", now_utc=ci_utc
    )
    perform_check_out(
        db, organization_id=org_uuid, employee_code="CMP-NORM", pin="1234", now_utc=co_utc
    )
    norm_session = db.get(AttendanceSession, norm_ci.session_id)

    # Missed check-in correction with exact same timestamps
    corr_res = client.post(
        "/api/v1/corrections",
        headers={"Authorization": f"Bearer {corr_emp_token}"},
        json={
            "target_date": "2026-05-13",
            "correction_type": "missed_check_in",
            "requested_check_in_at": ci_utc.isoformat(),
            "requested_check_out_at": co_utc.isoformat(),
            "reason": "Terminal offline during full shift",
        },
    )
    assert corr_res.status_code == 201, corr_res.text
    rev_res = client.patch(
        f"/api/v1/corrections/{corr_res.json()['id']}/review",
        headers={"Authorization": f"Bearer {token_a}"},
        json={"status": "approved", "reviewer_comment": "Matches supervisor log"},
    )
    assert rev_res.status_code == 200, rev_res.text

    corr_session = db.execute(
        select(AttendanceSession).where(
            AttendanceSession.employee_id == uuid.UUID(corr_emp_id),
            AttendanceSession.work_date == date(2026, 5, 13),
        )
    ).scalar_one()

    assert norm_session is not None
    assert corr_session.shift_id == norm_session.shift_id
    assert corr_session.gross_minutes == norm_session.gross_minutes == 515
    assert corr_session.break_minutes == norm_session.break_minutes == 30
    assert corr_session.net_minutes == norm_session.net_minutes == 485
    assert corr_session.is_late == norm_session.is_late is True
    assert corr_session.late_minutes == norm_session.late_minutes == 25
    assert corr_session.overtime_minutes == norm_session.overtime_minutes == 35
    assert corr_session.overtime_approved == norm_session.overtime_approved is False
    assert corr_session.status == norm_session.status == "late"

    # Scenario B: Existing session with an open break closed automatically on missed_check_out approval
    emp_obj = db.get(Employee, uuid.UUID(corr_emp_id))
    assert emp_obj is not None
    ci_b = perform_check_in(
        db,
        organization_id=org_uuid,
        employee_code="CMP-CORR",
        pin="1234",
        now_utc=datetime(2026, 5, 14, 5, 0, tzinfo=timezone.utc),  # 08:00 local on_time
    )
    start_employee_break(
        db,
        organization_id=org_uuid,
        employee=emp_obj,
        now_utc=datetime(2026, 5, 14, 9, 0, tzinfo=timezone.utc),
    )
    end_employee_break(
        db,
        organization_id=org_uuid,
        employee=emp_obj,
        now_utc=datetime(2026, 5, 14, 9, 45, tzinfo=timezone.utc),  # 45m recorded break
    )
    corr_b = client.post(
        "/api/v1/corrections",
        headers={"Authorization": f"Bearer {corr_emp_token}"},
        json={
            "target_date": "2026-05-14",
            "session_id": str(ci_b.session_id),
            "correction_type": "missed_check_out",
            "requested_check_out_at": "2026-05-14T13:00:00Z",  # 16:00 local -> 480m gross
            "reason": "Missed check-out punch",
        },
    )
    assert corr_b.status_code == 201, corr_b.text
    rev_b = client.patch(
        f"/api/v1/corrections/{corr_b.json()['id']}/review",
        headers={"Authorization": f"Bearer {token_a}"},
        json={"status": "approved"},
    )
    assert rev_b.status_code == 200, rev_b.text

    db.expire_all()
    sess_b = db.get(AttendanceSession, ci_b.session_id)
    assert sess_b is not None
    assert sess_b.gross_minutes == 480
    assert sess_b.break_minutes == 45
    assert sess_b.net_minutes == 435
    assert sess_b.status == "present"


def test_time_adjustment_recalculates_lateness_and_auto_closes_open_break(
    client: TestClient, db: Session
) -> None:
    org_a, _, token_a, _ = _onboard_two_orgs(client, db)
    org_uuid = uuid.UUID(org_a["id"])

    shift_res = client.post(
        "/api/v1/shifts",
        headers={"Authorization": f"Bearer {token_a}"},
        json={
            "name": "Shift Adjust",
            "shift_type": "morning",
            "start_time": "08:00:00",
            "end_time": "16:00:00",
            "grace_period_minutes": 10,
            "expected_work_minutes": 480,
            "break_duration_minutes": 30,
        },
    )
    assert shift_res.status_code == 201
    shift_id = shift_res.json()["id"]

    emp_id, emp_token = _create_employee(
        client, token_a, code="ADJ-01", email="adj01@alpha.example.com"
    )
    assert (
        client.post(
            "/api/v1/shifts/assignments",
            headers={"Authorization": f"Bearer {token_a}"},
            json={
                "shift_id": shift_id,
                "employee_id": emp_id,
                "effective_from": "2026-01-01",
            },
        ).status_code
        == 201
    )

    emp_obj = db.get(Employee, uuid.UUID(emp_id))
    assert emp_obj is not None

    # Late check-in (08:30 local -> 05:30Z), start break at 12:00 local (09:00Z) left OPEN
    ci = perform_check_in(
        db,
        organization_id=org_uuid,
        employee_code="ADJ-01",
        pin="1234",
        now_utc=datetime(2026, 5, 15, 5, 30, tzinfo=timezone.utc),
    )
    start_employee_break(
        db,
        organization_id=org_uuid,
        employee=emp_obj,
        now_utc=datetime(2026, 5, 15, 9, 0, tzinfo=timezone.utc),
    )

    # Approve time_adjustment fixing check-in to 08:00 local (05:00Z) and check-out to 16:00 local (13:00Z)
    adj_res = client.post(
        "/api/v1/corrections",
        headers={"Authorization": f"Bearer {emp_token}"},
        json={
            "target_date": "2026-05-15",
            "session_id": str(ci.session_id),
            "correction_type": "time_adjustment",
            "requested_check_in_at": "2026-05-15T08:00:00+03:00",
            "requested_check_out_at": "2026-05-15T16:00:00+03:00",
            "reason": "Terminal clock corrected after power loss",
        },
    )
    assert adj_res.status_code == 201, adj_res.text

    rev_res = client.patch(
        f"/api/v1/corrections/{adj_res.json()['id']}/review",
        headers={"Authorization": f"Bearer {token_a}"},
        json={"status": "approved", "reviewer_comment": "Approved adjustment"},
    )
    assert rev_res.status_code == 200, rev_res.text

    db.expire_all()
    sess = db.get(AttendanceSession, ci.session_id)
    assert sess is not None
    assert sess.is_open is False
    assert sess.is_late is False
    assert sess.late_minutes == 0
    # Break started at 09:00Z and auto-closed at 13:00Z -> 240m break, 480m gross, 240m net
    assert sess.gross_minutes == 480
    assert sess.break_minutes == 240
    assert sess.net_minutes == 240
    assert sess.status == "present"


def test_break_interval_guard_lifecycle_errors_and_early_departure_recalculation(
    client: TestClient, db: Session
) -> None:
    org_a, _, token_a, _ = _onboard_two_orgs(client, db)
    org_uuid = uuid.UUID(org_a["id"])

    # Shift: 08:00 - 16:00 Africa/Addis_Ababa (05:00Z - 13:00Z), 15m early departure threshold
    shift_res = client.post(
        "/api/v1/shifts",
        headers={"Authorization": f"Bearer {token_a}"},
        json={
            "name": "Early Dep Shift",
            "shift_type": "morning",
            "start_time": "08:00:00",
            "end_time": "16:00:00",
            "grace_period_minutes": 10,
            "early_departure_threshold_minutes": 15,
            "expected_work_minutes": 480,
            "break_duration_minutes": 30,
        },
    )
    assert shift_res.status_code == 201
    shift_id = shift_res.json()["id"]

    emp_id, emp_token = _create_employee(
        client, token_a, code="BRK-01", email="brk01@alpha.example.com"
    )
    emp_uuid = uuid.UUID(emp_id)
    assert (
        client.post(
            "/api/v1/shifts/assignments",
            headers={"Authorization": f"Bearer {token_a}"},
            json={
                "shift_id": shift_id,
                "employee_id": emp_id,
                "effective_from": "2026-01-01",
            },
        ).status_code
        == 201
    )

    # 1. Missing required timestamps for each correction_type -> HTTP 422
    missing_cases = [
        {"target_date": "2026-05-16", "correction_type": "missed_check_in", "reason": "No check-in"},
        {"target_date": "2026-05-16", "correction_type": "missed_check_out", "reason": "No check-out"},
        {"target_date": "2026-05-16", "correction_type": "time_adjustment", "reason": "No timestamps"},
    ]
    for payload in missing_cases:
        miss_res = client.post(
            "/api/v1/corrections",
            headers={"Authorization": f"Bearer {emp_token}"},
            json=payload,
        )
        assert miss_res.status_code == 422, f"{payload['correction_type']} -> {miss_res.status_code}"

    # 2. Check-in at 05:00Z (08:00 local) with OPEN break started at 09:00Z (12:00 local)
    emp_obj = db.get(Employee, emp_uuid)
    assert emp_obj is not None
    ci = perform_check_in(
        db,
        organization_id=org_uuid,
        employee_code="BRK-01",
        pin="1234",
        now_utc=datetime(2026, 5, 16, 5, 0, tzinfo=timezone.utc),
    )
    brk_res = start_employee_break(
        db,
        organization_id=org_uuid,
        employee=emp_obj,
        now_utc=datetime(2026, 5, 16, 9, 0, tzinfo=timezone.utc),
    )
    open_break_id = brk_res.id

    # Submission of checkout earlier than open break start (08:30Z < 09:00Z) rejected with 422
    early_brk_submit = client.post(
        "/api/v1/corrections",
        headers={"Authorization": f"Bearer {emp_token}"},
        json={
            "target_date": "2026-05-16",
            "session_id": str(ci.session_id),
            "correction_type": "missed_check_out",
            "requested_check_out_at": "2026-05-16T08:30:00Z",
            "reason": "Earlier than open break start",
        },
    )
    assert early_brk_submit.status_code == 422, early_brk_submit.text

    # Pre-insert invalid approval row bypassing submit validation: review must fail 422 with zero partial mutations
    invalid_brk_req = AttendanceCorrectionRequest(
        organization_id=org_uuid,
        employee_id=emp_uuid,
        session_id=ci.session_id,
        target_date=date(2026, 5, 16),
        correction_type="missed_check_out",
        requested_check_out_at=datetime(2026, 5, 16, 8, 30, tzinfo=timezone.utc),
        original_snapshot={"status": "on_time"},
        reason="Pre-existing checkout before open break",
        status="pending",
    )
    db.add(invalid_brk_req)
    db.commit()

    pre_summary = db.execute(
        select(AttendanceSummary).where(
            AttendanceSummary.employee_id == emp_uuid,
            AttendanceSummary.summary_date == date(2026, 5, 16),
        )
    ).scalar_one()
    pre_summary_state = (
        pre_summary.primary_status,
        pre_summary.total_gross_minutes,
        pre_summary.total_break_minutes,
        pre_summary.total_net_minutes,
    )

    bad_rev = client.patch(
        f"/api/v1/corrections/{invalid_brk_req.id}/review",
        headers={"Authorization": f"Bearer {token_a}"},
        json={"status": "approved", "reviewer_comment": "Should reject cleanly"},
    )
    assert bad_rev.status_code == 422, bad_rev.text

    db.expire_all()
    unchanged_req = db.get(AttendanceCorrectionRequest, invalid_brk_req.id)
    unchanged_sess = db.get(AttendanceSession, ci.session_id)
    unchanged_brk = db.get(BreakRecord, open_break_id)
    post_summary = db.execute(
        select(AttendanceSummary).where(
            AttendanceSummary.employee_id == emp_uuid,
            AttendanceSummary.summary_date == date(2026, 5, 16),
        )
    ).scalar_one()
    bad_audit = db.execute(
        select(AuditLog).where(
            AuditLog.action == "attendance_correction.approved",
            AuditLog.entity_id == str(invalid_brk_req.id),
        )
    ).scalar_one_or_none()
    assert unchanged_req is not None and unchanged_req.status == "pending"
    assert unchanged_sess is not None and unchanged_sess.is_open is True and unchanged_sess.check_out_at is None
    assert unchanged_brk is not None and unchanged_brk.is_open is True and unchanged_brk.break_end_at is None
    assert (
        post_summary.primary_status,
        post_summary.total_gross_minutes,
        post_summary.total_break_minutes,
        post_summary.total_net_minutes,
    ) == pre_summary_state
    assert bad_audit is None

    # 3. Rejected correction leaves session unchanged
    rej_res = client.patch(
        f"/api/v1/corrections/{invalid_brk_req.id}/review",
        headers={"Authorization": f"Bearer {token_a}"},
        json={"status": "rejected", "reviewer_comment": "Rejected invalid break overlap"},
    )
    assert rej_res.status_code == 200, rej_res.text
    assert rej_res.json()["status"] == "rejected"
    db.expire_all()
    still_open_sess = db.get(AttendanceSession, ci.session_id)
    assert still_open_sess is not None and still_open_sess.is_open is True and still_open_sess.check_out_at is None

    # Close break properly at 09:30Z (30m) and verify closed-break bounds check too
    end_employee_break(
        db,
        organization_id=org_uuid,
        employee=emp_obj,
        now_utc=datetime(2026, 5, 16, 9, 30, tzinfo=timezone.utc),
    )
    closed_brk_bad = client.post(
        "/api/v1/corrections",
        headers={"Authorization": f"Bearer {emp_token}"},
        json={
            "target_date": "2026-05-16",
            "session_id": str(ci.session_id),
            "correction_type": "missed_check_out",
            "requested_check_out_at": "2026-05-16T09:15:00Z",
            "reason": "Earlier than closed break end",
        },
    )
    assert closed_brk_bad.status_code == 422, closed_brk_bad.text

    # 4. Valid early-departure correction: checkout at 12:00Z (15:00 local, 60m before 16:00 end > 15m threshold)
    early_dep_req = client.post(
        "/api/v1/corrections",
        headers={"Authorization": f"Bearer {emp_token}"},
        json={
            "target_date": "2026-05-16",
            "session_id": str(ci.session_id),
            "correction_type": "missed_check_out",
            "requested_check_out_at": "2026-05-16T12:00:00Z",
            "reason": "Left 1 hour early with permission",
        },
    )
    assert early_dep_req.status_code == 201, early_dep_req.text
    early_corr_id = early_dep_req.json()["id"]

    ok_rev = client.patch(
        f"/api/v1/corrections/{early_corr_id}/review",
        headers={"Authorization": f"Bearer {token_a}"},
        json={"status": "approved", "reviewer_comment": "Approved early departure"},
    )
    assert ok_rev.status_code == 200, ok_rev.text

    # 5. Repeated approval attempt -> HTTP 409
    dup_rev = client.patch(
        f"/api/v1/corrections/{early_corr_id}/review",
        headers={"Authorization": f"Bearer {token_a}"},
        json={"status": "approved"},
    )
    assert dup_rev.status_code == 409, dup_rev.text

    db.expire_all()
    final_sess = db.get(AttendanceSession, ci.session_id)
    assert final_sess is not None
    assert final_sess.gross_minutes == 420
    assert final_sess.break_minutes == 30
    assert final_sess.net_minutes == 390
    assert final_sess.is_early_departure is True
    assert final_sess.early_departure_minutes == 60
    assert final_sess.status == "early_departure"


