from datetime import date, datetime, timezone
from typing import List, Optional
import uuid
from pydantic import BaseModel, Field, field_validator


class TerminalCreate(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    device_identifier: str = Field(min_length=3, max_length=120)
    location_id: Optional[uuid.UUID] = None


class TerminalOut(BaseModel):
    id: uuid.UUID
    organization_id: uuid.UUID
    name: str
    device_identifier: str
    location_id: Optional[uuid.UUID] = None
    location_name: Optional[str] = None
    is_active: bool
    last_seen_at: Optional[datetime] = None
    created_at: datetime


class TerminalCreatedResponse(TerminalOut):
    terminal_token: str


class TerminalInfoOut(BaseModel):
    terminal_id: uuid.UUID
    terminal_name: str
    organization_id: uuid.UUID
    organization_name: str
    organization_timezone: str
    location_id: Optional[uuid.UUID] = None
    location_name: Optional[str] = None
    break_tracking_enabled: bool
    reset_delay_seconds: int
    server_time_utc: datetime


class TerminalPunchRequest(BaseModel):
    employee_code: str = Field(min_length=1, max_length=64)
    pin: str = Field(min_length=4, max_length=12, pattern="^[0-9]+$")


class TerminalPunchResponse(BaseModel):
    action: str
    employee_name: str
    employee_code: str
    recorded_at_utc: datetime
    status: str
    message: str
    session_id: uuid.UUID
    gross_minutes: int = 0
    break_minutes: int = 0
    net_minutes: int = 0


class PortalShiftOptionOut(BaseModel):
    id: uuid.UUID
    name: str
    shift_type: str
    start_time: str
    end_time: str
    crosses_midnight: bool


class PortalContextOut(BaseModel):
    organization_name: str
    organization_slug: str
    organization_timezone: str
    terminal_name: str
    location_name: Optional[str] = None
    shifts: List[PortalShiftOptionOut]
    server_time_utc: datetime


class PortalAttendanceRequest(BaseModel):
    organization_slug: Optional[str] = Field(default=None, min_length=2, max_length=120)
    shift_id: uuid.UUID
    employee_code: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1, max_length=128)


class AttendanceSessionOut(BaseModel):
    id: uuid.UUID
    organization_id: uuid.UUID
    employee_id: uuid.UUID
    employee_code: str
    employee_name: str
    department_name: Optional[str] = None
    shift_id: Optional[uuid.UUID] = None
    shift_name: Optional[str] = None
    location_name: Optional[str] = None
    work_date: date
    check_in_at: datetime
    check_out_at: Optional[datetime] = None
    status: str
    is_open: bool
    is_unlinked: bool = False
    is_stale_open: bool = False
    is_late: bool
    late_minutes: int
    is_early_departure: bool
    early_departure_minutes: int
    gross_minutes: int
    break_minutes: int
    net_minutes: int
    overtime_minutes: int
    overtime_approved: bool


class ManagerResolveOpenSessionRequest(BaseModel):
    check_out_at: datetime
    reason: str = Field(min_length=1, max_length=1000)

    @field_validator("check_out_at")
    @classmethod
    def require_aware_utc(cls, value: datetime) -> datetime:
        if value.tzinfo is None or value.utcoffset() is None:
            raise ValueError("check_out_at must include a timezone offset or 'Z' (UTC)")
        return value.astimezone(timezone.utc)

    @field_validator("reason")
    @classmethod
    def require_non_empty_reason(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Resolution reason is required")
        return cleaned


class ManagerAssignShiftRequest(BaseModel):
    shift_id: uuid.UUID
    reason: str = Field(min_length=1, max_length=1000)

    @field_validator("reason")
    @classmethod
    def require_non_empty_reason(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Review reason is required")
        return cleaned


class DashboardMetricsOut(BaseModel):
    total_active_employees: int
    present_today: int
    absent_today: int
    late_today: int
    currently_working: int
    stale_open_sessions: int = 0
    currently_on_break: int
    incomplete_attendance: int
    approved_leave_today: int
    daily_trend: List[dict]
    department_comparison: List[dict]
