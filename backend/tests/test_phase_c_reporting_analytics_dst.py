from datetime import date, datetime, timezone
import uuid
from zoneinfo import ZoneInfo

from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import settings
from app.models.attendance import AttendanceSession
from app.models.organization import Organization
from app.models.platform import AuditLog
from app.services import attendance_service
from app.services.attendance_service import perform_check_in, perform_check_out
from app.services.platform_service import get_platform_analytics
from app.services.report_service import generate_daily_report, generate_monthly_report
from tests.test_auth_and_tenancy import _login, _onboard_two_orgs
from tests.test_phase3_employee_password import _create_shift


def _create_org(
    client: TestClient,
    platform_token: str,
    *,
    name: str,
    email: str,
    tz_name: str,
) -> tuple[dict, str]:
    res = client.post(
        "/api/v1/platform/organizations",
        headers={"Authorization": f"Bearer {platform_token}"},
        json={
            "name": name,
            "organization_type": "hotel",
            "contact_person": "Manager",
            "business_email": f"biz-{email}",
            "phone_number": "+251911000222",
            "country": "Testland",
            "timezone": tz_name,
            "admin_full_name": "Org Admin",
            "admin_email": email,
            "admin_password": "StrongPassword!2026",
        },
    )
    assert res.status_code == 201, res.text
    token = _login(client, email, "StrongPassword!2026")
    return res.json(), token


def _create_emp_with_account(
    client: TestClient,
    token: str,
    *,
    code: str,
    email: str,
    location_id: str | None = None,
    pin: str = "1234",
) -> tuple[str, str]:
    payload: dict = {
        "employee_code": code,
        "first_name": "Staff",
        "last_name": code,
        "email": email,
        "phone_number": "+251911333444",
        "employment_start_date": "2025-01-01",
        "pin": pin,
        "create_user_account": True,
        "user_password": "StaffPassword!2026",
    }
    if location_id is not None:
        payload["location_id"] = location_id
    res = client.post(
        "/api/v1/employees",
        headers={"Authorization": f"Bearer {token}"},
        json=payload,
    )
    assert res.status_code == 201, res.text
    emp_tok = _login(client, email, "StaffPassword!2026")
    return res.json()["id"], emp_tok


def test_unlinked_pin_session_lifecycle_visibility_reports_and_correction(
    client: TestClient, db: Session
) -> None:
    org_a, _, token_a, _ = _onboard_two_orgs(client, db)
    org_uuid = uuid.UUID(org_a["id"])
    tz = ZoneInfo("Africa/Addis_Ababa")

    night_shift = _create_shift(client, token_a, "Night Unlinked", "22:00:00", "06:00:00")
    emp_id, emp_tok = _create_emp_with_account(
        client, token_a, code="UNL-01", email="unl01@alpha.example.com"
    )
    assert (
        client.post(
            "/api/v1/shifts/assignments",
            headers={"Authorization": f"Bearer {token_a}"},
            json={
                "shift_id": night_shift["id"],
                "employee_id": emp_id,
                "effective_from": "2026-01-01",
            },
        ).status_code
        == 201
    )

    # 07:00 AM punch (outside 22:00-06:00) creates unlinked session
    ci = perform_check_in(
        db,
        organization_id=org_uuid,
        employee_code="UNL-01",
        pin="1234",
        now_utc=datetime(2026, 5, 20, 7, 0, tzinfo=tz).astimezone(timezone.utc),
    )
    co = perform_check_out(
        db,
        organization_id=org_uuid,
        employee_code="UNL-01",
        pin="1234",
        now_utc=datetime(2026, 5, 20, 11, 0, tzinfo=tz).astimezone(timezone.utc),
    )
    assert co.gross_minutes == 240
    assert co.net_minutes == 240

    # Visible to org admin in /attendance/sessions
    sessions_res = client.get(
        "/api/v1/attendance/sessions?work_date=2026-05-20",
        headers={"Authorization": f"Bearer {token_a}"},
    )
    assert sessions_res.status_code == 200
    items = sessions_res.json()
    assert len(items) == 1
    assert items[0]["shift_name"] is None
    assert items[0]["status"] == "present"
    assert items[0]["net_minutes"] == 240

    # Appears accurately in daily & monthly reports without duplicate counting
    daily_res = client.get(
        "/api/v1/reports/daily?report_date=2026-05-20",
        headers={"Authorization": f"Bearer {token_a}"},
    )
    assert daily_res.status_code == 200
    assert len(daily_res.json()) == 1
    assert daily_res.json()[0]["shift"] == "Unassigned"
    assert daily_res.json()[0]["net_minutes"] == 240

    monthly_res = client.get(
        "/api/v1/reports/monthly?year=2026&month=5",
        headers={"Authorization": f"Bearer {token_a}"},
    )
    assert monthly_res.status_code == 200
    emp_row = next(r for r in monthly_res.json() if r["employee_code"] == "UNL-01")
    assert emp_row["days_worked"] == 1
    assert emp_row["total_net_hours"] == 4.0

    # Correctable via /corrections workflow
    corr_res = client.post(
        "/api/v1/corrections",
        headers={"Authorization": f"Bearer {emp_tok}"},
        json={
            "target_date": "2026-05-20",
            "session_id": str(ci.session_id),
            "correction_type": "time_adjustment",
            "requested_check_out_at": "2026-05-20T12:00:00+03:00",
            "reason": "Worked an extra hour on unscheduled task",
        },
    )
    assert corr_res.status_code == 201, corr_res.text
    rev_res = client.patch(
        f"/api/v1/corrections/{corr_res.json()['id']}/review",
        headers={"Authorization": f"Bearer {token_a}"},
        json={"status": "approved"},
    )
    assert rev_res.status_code == 200

    db.expire_all()
    sess = db.get(AttendanceSession, ci.session_id)
    assert sess is not None
    assert sess.shift_id is None
    assert sess.net_minutes == 300


def test_org_local_report_defaults_across_utc_midnight_and_month_year_boundaries(
    client: TestClient, db: Session, monkeypatch
) -> None:
    platform_token = _login(
        client, settings.PLATFORM_ADMIN_EMAIL, settings.PLATFORM_ADMIN_PASSWORD
    )
    # Two orgs spanning year-end UTC boundary at 2025-12-31T22:30:00Z:
    # - Addis (UTC+3) is 2026-01-01 01:30 (year=2026, month=1, date=2026-01-01)
    # - New York (UTC-5) is 2025-12-31 17:30 (year=2025, month=12, date=2025-12-31)
    org_addis, tok_addis = _create_org(
        client,
        platform_token,
        name="Addis Reports",
        email="rep-addis@ex.com",
        tz_name="Africa/Addis_Ababa",
    )
    org_ny, tok_ny = _create_org(
        client,
        platform_token,
        name="NY Reports",
        email="rep-ny@ex.com",
        tz_name="America/New_York",
    )

    addis_emp_id, addis_emp_tok = _create_emp_with_account(
        client, tok_addis, code="REP-ET", email="repet@ex.com"
    )
    ny_emp_id, _ = _create_emp_with_account(
        client, tok_ny, code="REP-NY", email="repny@ex.com"
    )

    # Location timezone must NOT override Organization timezone in Phase C
    loc_res = client.post(
        "/api/v1/organizations/locations",
        headers={"Authorization": f"Bearer {tok_addis}"},
        json={"name": "Branch", "code": "BR1", "timezone": "America/Los_Angeles"},
    )
    assert loc_res.status_code == 201
    addis_loc_id = loc_res.json()["id"]

    # Record Addis punch at 2026-01-01 01:30 local (2025-12-31T22:30:00Z)
    perform_check_in(
        db,
        organization_id=uuid.UUID(org_addis["id"]),
        employee_code="REP-ET",
        pin="1234",
        location_id=uuid.UUID(addis_loc_id),
        now_utc=datetime(2025, 12, 31, 22, 30, tzinfo=timezone.utc),
    )
    # Record NY punch at 2025-12-31 17:30 EST (2025-12-31T22:30:00Z)
    perform_check_in(
        db,
        organization_id=uuid.UUID(org_ny["id"]),
        employee_code="REP-NY",
        pin="1234",
        now_utc=datetime(2025, 12, 31, 22, 30, tzinfo=timezone.utc),
    )

    # Approve a 4-day leave crossing year-end: 2025-12-30 .. 2026-01-02 (2 days Dec, 2 days Jan)
    lt_id = client.get(
        "/api/v1/leave/types", headers={"Authorization": f"Bearer {tok_addis}"}
    ).json()[0]["id"]
    lv_res = client.post(
        "/api/v1/leave/requests",
        headers={"Authorization": f"Bearer {addis_emp_tok}"},
        json={
            "leave_type_id": lt_id,
            "start_date": "2025-12-30",
            "end_date": "2026-01-02",
            "reason": "Year-end leave",
        },
    )
    assert lv_res.status_code == 201
    assert (
        client.patch(
            f"/api/v1/leave/requests/{lv_res.json()['id']}/review",
            headers={"Authorization": f"Bearer {tok_addis}"},
            json={"status": "approved"},
        ).status_code
        == 200
    )

    dec_rows = generate_monthly_report(
        db, organization_id=uuid.UUID(org_addis["id"]), year=2025, month=12
    )
    jan_rows = generate_monthly_report(
        db, organization_id=uuid.UUID(org_addis["id"]), year=2026, month=1
    )
    assert dec_rows[0]["approved_leave_days"] == 2
    assert jan_rows[0]["approved_leave_days"] == 2

    # Freeze organization_local_today reference clock to 2025-12-31T22:30:00Z
    orig_org_local_today = attendance_service.organization_local_today

    def _frozen_today(db_sess, org_id, *, now_utc=None):
        return orig_org_local_today(
            db_sess,
            org_id,
            now_utc=datetime(2025, 12, 31, 22, 30, tzinfo=timezone.utc),
        )

    monkeypatch.setattr("app.api.v1.reports.organization_local_today", _frozen_today)

    # Omitted query params default to each organization's local calendar date
    addis_daily = client.get(
        "/api/v1/reports/daily", headers={"Authorization": f"Bearer {tok_addis}"}
    )
    ny_daily = client.get(
        "/api/v1/reports/daily", headers={"Authorization": f"Bearer {tok_ny}"}
    )
    assert addis_daily.status_code == 200 and len(addis_daily.json()) == 1
    assert addis_daily.json()[0]["work_date"] == "2026-01-01"
    assert addis_daily.json()[0]["check_in_at"].startswith("2026-01-01T01:30:00+03:00")

    assert ny_daily.status_code == 200 and len(ny_daily.json()) == 1
    assert ny_daily.json()[0]["work_date"] == "2025-12-31"
    assert ny_daily.json()[0]["check_in_at"].startswith("2025-12-31T17:30:00-05:00")

    # Monthly defaults: Addis sees 2026-01 (1 worked day), NY sees 2025-12 (1 worked day)
    addis_monthly = client.get(
        "/api/v1/reports/monthly", headers={"Authorization": f"Bearer {tok_addis}"}
    )
    ny_monthly = client.get(
        "/api/v1/reports/monthly", headers={"Authorization": f"Bearer {tok_ny}"}
    )
    assert addis_monthly.status_code == 200 and addis_monthly.json()[0]["days_worked"] == 1
    assert addis_monthly.json()[0]["approved_leave_days"] == 2
    assert ny_monthly.status_code == 200 and ny_monthly.json()[0]["days_worked"] == 1

    # Explicit user filter overrides org-local default
    ny_empty_jan = client.get(
        "/api/v1/reports/daily?report_date=2026-01-01",
        headers={"Authorization": f"Bearer {tok_ny}"},
    )
    assert ny_empty_jan.status_code == 200 and ny_empty_jan.json() == []


def test_platform_analytics_uses_per_organization_local_dates_and_audit_timezones(
    client: TestClient, db: Session
) -> None:
    platform_token = _login(
        client, settings.PLATFORM_ADMIN_EMAIL, settings.PLATFORM_ADMIN_PASSWORD
    )
    org_et, tok_et = _create_org(
        client, platform_token, name="Addis Co", email="pa-et@ex.com", tz_name="Africa/Addis_Ababa"
    )
    org_uk, tok_uk = _create_org(
        client, platform_token, name="London Co", email="pa-uk@ex.com", tz_name="Europe/London"
    )
    org_ny, tok_ny = _create_org(
        client, platform_token, name="NY Co", email="pa-ny@ex.com", tz_name="America/New_York"
    )

    _create_emp_with_account(client, tok_et, code="ET-1", email="e-et@ex.com")
    _create_emp_with_account(client, tok_uk, code="UK-1", email="e-uk@ex.com")
    _create_emp_with_account(client, tok_ny, code="NY-1", email="e-ny@ex.com")

    # Punch at 2026-05-10T22:30:00Z:
    # - Addis (UTC+3) = 2026-05-11 01:30 (work_date=2026-05-11)
    # - London (BST UTC+1) = 2026-05-10 23:30 (work_date=2026-05-10)
    # - NY (EDT UTC-4) = 2026-05-10 18:30 (work_date=2026-05-10)
    punch_instant = datetime(2026, 5, 10, 22, 30, tzinfo=timezone.utc)
    perform_check_in(db, organization_id=uuid.UUID(org_et["id"]), employee_code="ET-1", pin="1234", now_utc=punch_instant)
    perform_check_in(db, organization_id=uuid.UUID(org_uk["id"]), employee_code="UK-1", pin="1234", now_utc=punch_instant)
    perform_check_in(db, organization_id=uuid.UUID(org_ny["id"]), employee_code="NY-1", pin="1234", now_utc=punch_instant)

    # At 2026-05-10T22:30Z, all 3 orgs are on their respective local "today"
    analytics_at_2230 = get_platform_analytics(db, now_utc=punch_instant)
    assert analytics_at_2230.total_attendance_sessions_today == 3

    # 1 hour later (2026-05-10T23:30Z), London crossed midnight to 2026-05-11 while NY is still 2026-05-10
    analytics_at_2330 = get_platform_analytics(
        db, now_utc=datetime(2026, 5, 10, 23, 30, tzinfo=timezone.utc)
    )
    assert analytics_at_2330.total_attendance_sessions_today == 2

    # Platform audit logs return organization_timezone for multi-org display
    logs_res = client.get(
        "/api/v1/platform/audit-logs?limit=200",
        headers={"Authorization": f"Bearer {platform_token}"},
    )
    assert logs_res.status_code == 200
    logs = logs_res.json()
    uk_logs = [l for l in logs if l["organization_id"] == org_uk["id"]]
    ny_logs = [l for l in logs if l["organization_id"] == org_ny["id"]]
    assert uk_logs and all(l["organization_timezone"] == "Europe/London" for l in uk_logs)
    assert ny_logs and all(l["organization_timezone"] == "America/New_York" for l in ny_logs)


def test_dst_overnight_shifts_spring_forward_and_fall_back_london_and_new_york(
    client: TestClient, db: Session
) -> None:
    platform_token = _login(
        client, settings.PLATFORM_ADMIN_EMAIL, settings.PLATFORM_ADMIN_PASSWORD
    )
    org_uk, tok_uk = _create_org(
        client, platform_token, name="London DST", email="dst-uk@ex.com", tz_name="Europe/London"
    )
    org_ny, tok_ny = _create_org(
        client, platform_token, name="NY DST", email="dst-ny@ex.com", tz_name="America/New_York"
    )

    uk_shift = _create_shift(client, tok_uk, "UK Night", "22:00:00", "06:00:00")
    ny_shift = _create_shift(client, tok_ny, "NY Night", "22:00:00", "06:00:00")

    uk_emp1, _ = _create_emp_with_account(client, tok_uk, code="UK-S1", email="uks1@ex.com")
    uk_emp2, _ = _create_emp_with_account(client, tok_uk, code="UK-S2", email="uks2@ex.com")
    ny_emp1, _ = _create_emp_with_account(client, tok_ny, code="NY-S1", email="nys1@ex.com")
    ny_emp2, _ = _create_emp_with_account(client, tok_ny, code="NY-S2", email="nys2@ex.com")

    for tok, sid, eid in (
        (tok_uk, uk_shift["id"], uk_emp1),
        (tok_uk, uk_shift["id"], uk_emp2),
        (tok_ny, ny_shift["id"], ny_emp1),
        (tok_ny, ny_shift["id"], ny_emp2),
    ):
        assert (
            client.post(
                "/api/v1/shifts/assignments",
                headers={"Authorization": f"Bearer {tok}"},
                json={
                    "shift_id": sid,
                    "employee_id": eid,
                    "effective_from": "2026-01-01",
                },
            ).status_code
            == 201
        )

    uk_tz = ZoneInfo("Europe/London")
    ny_tz = ZoneInfo("America/New_York")

    # 1. Normal winter overnight shift in Europe/London (480m elapsed)
    perform_check_in(
        db,
        organization_id=uuid.UUID(org_uk["id"]),
        employee_code="UK-S1",
        pin="1234",
        now_utc=datetime(2026, 1, 15, 22, 0, tzinfo=uk_tz).astimezone(timezone.utc),
    )
    co_win = perform_check_out(
        db,
        organization_id=uuid.UUID(org_uk["id"]),
        employee_code="UK-S1",
        pin="1234",
        now_utc=datetime(2026, 1, 16, 6, 0, tzinfo=uk_tz).astimezone(timezone.utc),
    )
    assert co_win.gross_minutes == 480 and co_win.status == "present"

    # 2. Europe/London Spring Forward (2026-03-29 01:00 GMT -> 02:00 BST):
    # Wall shift 22:00 - 06:00 has 420 real elapsed UTC minutes (7h)
    ci_uk_sf = perform_check_in(
        db,
        organization_id=uuid.UUID(org_uk["id"]),
        employee_code="UK-S1",
        pin="1234",
        now_utc=datetime(2026, 3, 28, 22, 0, tzinfo=uk_tz).astimezone(timezone.utc),
    )
    co_uk_sf = perform_check_out(
        db,
        organization_id=uuid.UUID(org_uk["id"]),
        employee_code="UK-S1",
        pin="1234",
        now_utc=datetime(2026, 3, 29, 6, 0, tzinfo=uk_tz).astimezone(timezone.utc),
    )
    assert co_uk_sf.gross_minutes == 420
    assert co_uk_sf.status == "present"  # right on shift_end_utc, not early departure
    uk_sf_report = generate_daily_report(
        db, organization_id=uuid.UUID(org_uk["id"]), report_date=date(2026, 3, 28)
    )
    assert uk_sf_report[0]["check_in_at"] == "2026-03-28T22:00:00+00:00"
    assert uk_sf_report[0]["check_out_at"] == "2026-03-29T06:00:00+01:00"

    # Post-midnight punch after Spring Forward jump (02:30 BST = 01:30Z -> 210 real minutes late)
    ci_uk_sf_late = perform_check_in(
        db,
        organization_id=uuid.UUID(org_uk["id"]),
        employee_code="UK-S2",
        pin="1234",
        now_utc=datetime(2026, 3, 29, 1, 30, tzinfo=timezone.utc),
    )
    sess_uk_late = db.get(AttendanceSession, ci_uk_sf_late.session_id)
    assert sess_uk_late is not None
    assert sess_uk_late.work_date == date(2026, 3, 28)
    assert sess_uk_late.late_minutes == 210
    perform_check_out(
        db,
        organization_id=uuid.UUID(org_uk["id"]),
        employee_code="UK-S2",
        pin="1234",
        now_utc=datetime(2026, 3, 29, 6, 0, tzinfo=uk_tz).astimezone(timezone.utc),
    )

    # 3. Europe/London Fall Back (2026-10-25 02:00 BST -> 01:00 GMT):
    # Wall shift 22:00 - 06:00 has 540 real elapsed UTC minutes (9h)
    perform_check_in(
        db,
        organization_id=uuid.UUID(org_uk["id"]),
        employee_code="UK-S1",
        pin="1234",
        now_utc=datetime(2026, 10, 24, 22, 0, tzinfo=uk_tz).astimezone(timezone.utc),
    )
    co_uk_fb = perform_check_out(
        db,
        organization_id=uuid.UUID(org_uk["id"]),
        employee_code="UK-S1",
        pin="1234",
        now_utc=datetime(2026, 10, 25, 6, 0, tzinfo=uk_tz).astimezone(timezone.utc),
    )
    assert co_uk_fb.gross_minutes == 540
    uk_fb_report = generate_daily_report(
        db, organization_id=uuid.UUID(org_uk["id"]), report_date=date(2026, 10, 24)
    )
    assert uk_fb_report[0]["check_in_at"] == "2026-10-24T22:00:00+01:00"
    assert uk_fb_report[0]["check_out_at"] == "2026-10-25T06:00:00+00:00"

    # 4. America/New_York Spring Forward (2026-03-08 02:00 EST -> 03:00 EDT): 420m elapsed
    perform_check_in(
        db,
        organization_id=uuid.UUID(org_ny["id"]),
        employee_code="NY-S1",
        pin="1234",
        now_utc=datetime(2026, 3, 7, 22, 0, tzinfo=ny_tz).astimezone(timezone.utc),
    )
    co_ny_sf = perform_check_out(
        db,
        organization_id=uuid.UUID(org_ny["id"]),
        employee_code="NY-S1",
        pin="1234",
        now_utc=datetime(2026, 3, 8, 6, 0, tzinfo=ny_tz).astimezone(timezone.utc),
    )
    assert co_ny_sf.gross_minutes == 420
    ny_sf_report = generate_daily_report(
        db, organization_id=uuid.UUID(org_ny["id"]), report_date=date(2026, 3, 7)
    )
    assert ny_sf_report[0]["check_in_at"] == "2026-03-07T22:00:00-05:00"
    assert ny_sf_report[0]["check_out_at"] == "2026-03-08T06:00:00-04:00"

    # 5. America/New_York Fall Back (2026-11-01 02:00 EDT -> 01:00 EST): 540m elapsed + fold=1 punch
    perform_check_in(
        db,
        organization_id=uuid.UUID(org_ny["id"]),
        employee_code="NY-S1",
        pin="1234",
        now_utc=datetime(2026, 10, 31, 22, 0, tzinfo=ny_tz).astimezone(timezone.utc),
    )
    co_ny_fb = perform_check_out(
        db,
        organization_id=uuid.UUID(org_ny["id"]),
        employee_code="NY-S1",
        pin="1234",
        now_utc=datetime(2026, 11, 1, 6, 0, tzinfo=ny_tz).astimezone(timezone.utc),
    )
    assert co_ny_fb.gross_minutes == 540
    ny_fb_report = generate_daily_report(
        db, organization_id=uuid.UUID(org_ny["id"]), report_date=date(2026, 10, 31)
    )
    assert ny_fb_report[0]["check_in_at"] == "2026-10-31T22:00:00-04:00"
    assert ny_fb_report[0]["check_out_at"] == "2026-11-01T06:00:00-05:00"

    # Ambiguous wall-hour second occurrence (2026-11-01 01:30 EST, fold=1 = 06:30Z -> 270 real mins late)
    ci_ny_fold1 = perform_check_in(
        db,
        organization_id=uuid.UUID(org_ny["id"]),
        employee_code="NY-S2",
        pin="1234",
        now_utc=datetime(2026, 11, 1, 1, 30, tzinfo=ny_tz, fold=1).astimezone(timezone.utc),
    )
    sess_ny_fold1 = db.get(AttendanceSession, ci_ny_fold1.session_id)
    assert sess_ny_fold1 is not None
    assert sess_ny_fold1.work_date == date(2026, 10, 31)
    assert sess_ny_fold1.late_minutes == 270
