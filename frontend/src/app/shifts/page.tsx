"use client";

import React, { useCallback, useEffect, useState } from "react";
import { CalendarClock, CalendarDays, Pencil, Plus, Trash2, X } from "lucide-react";
import { AppShell } from "@/components/ui/AppShell";
import { AlertBanners, useAutoDismissNotice } from "@/components/ui/NoticeBanner";
import { ApiError, apiFetch } from "@/lib/api";
import { useAuth } from "@/lib/auth-context";
import { getCalendarPartsInTimezone, resolveSafeTimezone } from "@/lib/timezone";

interface Holiday {
  id: string;
  name: string;
  holiday_date: string;
  is_paid: boolean;
}

interface Shift {
  id: string;
  name: string;
  shift_type: string;
  start_time: string;
  end_time: string;
  crosses_midnight: boolean;
  grace_period_minutes: number;
  expected_work_minutes: number;
}

interface ShiftAssignment {
  id: string;
  shift_name: string | null;
  employee_name: string | null;
  department_name: string | null;
  effective_from: string;
  effective_to: string | null;
}

interface Employee {
  id: string;
  employee_code: string;
  first_name: string;
  last_name: string;
}

interface Department {
  id: string;
  name: string;
}

function normalizeTimeHHMM(raw: string): string | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/.exec(raw.trim());
  if (!match) return null;
  return `${match[1]}:${match[2]}`;
}

function toApiTime(raw: string): string | null {
  const hhmm = normalizeTimeHHMM(raw);
  return hhmm ? `${hhmm}:00` : null;
}

function timeToMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

function describeShiftWindow(
  startRaw: string,
  endRaw: string,
  crossesMidnight: boolean
): { valid: boolean; error: string | null; summary: string | null } {
  const start = normalizeTimeHHMM(startRaw);
  const end = normalizeTimeHHMM(endRaw);
  if (!start || !end) {
    return {
      valid: false,
      error: "Please enter valid 24-hour Start Time and End Time values (HH:MM).",
      summary: null,
    };
  }
  if (start === end) {
    return {
      valid: false,
      error: "Start time and end time cannot be identical.",
      summary: null,
    };
  }
  const startMins = timeToMinutes(start);
  const endMins = timeToMinutes(end);
  const overnight = crossesMidnight || endMins < startMins;
  const durationMins = overnight ? 1440 - startMins + endMins : endMins - startMins;
  const hrs = Math.floor(durationMins / 60);
  const mins = durationMins % 60;
  const durLabel = mins > 0 ? `${hrs}h ${String(mins).padStart(2, "0")}m` : `${hrs}h`;
  return {
    valid: true,
    error: null,
    summary: `${start} – ${end} (24h • ${overnight ? "Overnight (+1d)" : "Same day"} • ${durLabel})`,
  };
}

export default function ShiftsPage() {
  const { user, hasPermission } = useAuth();
  const orgTimezone = user?.organization_timezone;
  const safeTimezone = resolveSafeTimezone(orgTimezone);
  const canManage = hasPermission("shift:manage");

  const [shifts, setShifts] = useState<Shift[]>([]);
  const [assignments, setAssignments] = useState<ShiftAssignment[]>([]);
  const [holidays, setHolidays] = useState<Holiday[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);

  const { notice, error, showNotice, showError, dismissNotice, dismissError } =
    useAutoDismissNotice(4500);

  const [shiftForm, setShiftForm] = useState({
    name: "",
    shift_type: "morning",
    start_time: "08:00",
    end_time: "17:00",
    crosses_midnight: false,
    grace_period_minutes: 10,
    expected_work_minutes: 480,
  });

  const [editingShift, setEditingShift] = useState<Shift | null>(null);
  const [editForm, setEditForm] = useState({
    name: "",
    shift_type: "morning",
    start_time: "08:00",
    end_time: "17:00",
    crosses_midnight: false,
    grace_period_minutes: 10,
    expected_work_minutes: 480,
  });
  const [editError, setEditError] = useState<string | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);

  const [assignForm, setAssignForm] = useState({
    shift_id: "",
    employee_id: "",
    department_id: "",
    effective_from: "",
  });

  const [holidayForm, setHolidayForm] = useState({
    name: "",
    holiday_date: "",
    is_paid: true,
  });

  const loadData = useCallback(async () => {
    try {
      const [s, a, h] = await Promise.all([
        apiFetch<Shift[]>("/shifts"),
        apiFetch<ShiftAssignment[]>("/shifts/assignments"),
        apiFetch<Holiday[]>("/shifts/holidays"),
      ]);
      setShifts(s);
      setAssignments(a);
      setHolidays(h);
      if (canManage) {
        const [empData, deptData] = await Promise.all([
          apiFetch<{ items: Employee[] }>("/employees?page_size=200"),
          apiFetch<Department[]>("/organizations/departments"),
        ]);
        setEmployees(empData.items);
        setDepartments(deptData);
      }
    } catch (err) {
      showError(err instanceof ApiError ? err.message : "Failed to load shifts");
    }
  }, [canManage, showError]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [s, a, h] = await Promise.all([
          apiFetch<Shift[]>("/shifts"),
          apiFetch<ShiftAssignment[]>("/shifts/assignments"),
          apiFetch<Holiday[]>("/shifts/holidays"),
        ]);
        const [empData, deptData] = canManage
          ? await Promise.all([
              apiFetch<{ items: Employee[] }>("/employees?page_size=200"),
              apiFetch<Department[]>("/organizations/departments"),
            ])
          : [{ items: [] }, []];
        if (!cancelled) {
          setShifts(s);
          setAssignments(a);
          setHolidays(h);
          setEmployees(empData.items);
          setDepartments(deptData);
          const localToday = getCalendarPartsInTimezone(orgTimezone).date;
          setAssignForm((prev) =>
            prev.effective_from ? prev : { ...prev, effective_from: localToday }
          );
        }
      } catch (err) {
        if (!cancelled) {
          showError(err instanceof ApiError ? err.message : "Failed to load shifts");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [canManage, orgTimezone, showError]);

  const updateCreateTimes = (nextStart: string, nextEnd: string) => {
    const startNorm = normalizeTimeHHMM(nextStart);
    const endNorm = normalizeTimeHHMM(nextEnd);
    const derivedOvernight = Boolean(startNorm && endNorm && endNorm < startNorm);
    setShiftForm((prev) => ({
      ...prev,
      start_time: nextStart,
      end_time: nextEnd,
      crosses_midnight: derivedOvernight,
    }));
  };

  const updateEditTimes = (nextStart: string, nextEnd: string) => {
    const startNorm = normalizeTimeHHMM(nextStart);
    const endNorm = normalizeTimeHHMM(nextEnd);
    const derivedOvernight = Boolean(startNorm && endNorm && endNorm < startNorm);
    setEditForm((prev) => ({
      ...prev,
      start_time: nextStart,
      end_time: nextEnd,
      crosses_midnight: derivedOvernight,
    }));
  };

  const handleCreateShift = async (e: React.FormEvent) => {
    e.preventDefault();
    dismissError();
    const trimmedName = shiftForm.name.trim();
    if (trimmedName.length < 2) {
      showError("Shift name must be at least 2 characters.");
      return;
    }

    const preview = describeShiftWindow(
      shiftForm.start_time,
      shiftForm.end_time,
      shiftForm.crosses_midnight
    );
    const startApi = toApiTime(shiftForm.start_time);
    const endApi = toApiTime(shiftForm.end_time);
    if (!preview.valid || !startApi || !endApi) {
      showError(preview.error ?? "Invalid shift start or end time.");
      return;
    }

    const startNorm = normalizeTimeHHMM(shiftForm.start_time)!;
    const endNorm = normalizeTimeHHMM(shiftForm.end_time)!;

    try {
      await apiFetch("/shifts", {
        method: "POST",
        body: JSON.stringify({
          ...shiftForm,
          name: trimmedName,
          start_time: startApi,
          end_time: endApi,
          crosses_midnight: shiftForm.crosses_midnight || endNorm < startNorm,
        }),
      });
      setShiftForm((prev) => ({ ...prev, name: "" }));
      await loadData();
      showNotice(`Created shift '${trimmedName}' (${startNorm} – ${endNorm}).`);
    } catch (err) {
      showError(err instanceof ApiError ? err.message : "Failed to create shift");
    }
  };

  const openEditModal = (shift: Shift) => {
    const startNorm = normalizeTimeHHMM(shift.start_time) ?? "08:00";
    const endNorm = normalizeTimeHHMM(shift.end_time) ?? "17:00";
    setEditingShift(shift);
    setEditError(null);
    setEditForm({
      name: shift.name,
      shift_type: shift.shift_type,
      start_time: startNorm,
      end_time: endNorm,
      crosses_midnight: shift.crosses_midnight || endNorm < startNorm,
      grace_period_minutes: shift.grace_period_minutes,
      expected_work_minutes: shift.expected_work_minutes,
    });
  };

  const handleUpdateShift = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingShift) return;
    setEditError(null);
    dismissError();

    const trimmedName = editForm.name.trim();
    if (trimmedName.length < 2) {
      setEditError("Shift name must be at least 2 characters.");
      return;
    }

    const preview = describeShiftWindow(
      editForm.start_time,
      editForm.end_time,
      editForm.crosses_midnight
    );
    const startApi = toApiTime(editForm.start_time);
    const endApi = toApiTime(editForm.end_time);
    if (!preview.valid || !startApi || !endApi) {
      setEditError(preview.error ?? "Invalid shift start or end time.");
      return;
    }

    const startNorm = normalizeTimeHHMM(editForm.start_time)!;
    const endNorm = normalizeTimeHHMM(editForm.end_time)!;

    setSavingEdit(true);
    try {
      await apiFetch(`/shifts/${editingShift.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          name: trimmedName,
          shift_type: editForm.shift_type,
          start_time: startApi,
          end_time: endApi,
          crosses_midnight: editForm.crosses_midnight || endNorm < startNorm,
          grace_period_minutes: editForm.grace_period_minutes,
          expected_work_minutes: editForm.expected_work_minutes,
        }),
      });
      setEditingShift(null);
      await loadData();
      showNotice(`Updated shift '${trimmedName}' (${startNorm} – ${endNorm}).`);
    } catch (err) {
      setEditError(err instanceof ApiError ? err.message : "Failed to update shift");
    } finally {
      setSavingEdit(false);
    }
  };

  const handleAssignShift = async (e: React.FormEvent) => {
    e.preventDefault();
    dismissError();
    try {
      await apiFetch("/shifts/assignments", {
        method: "POST",
        body: JSON.stringify({
          shift_id: assignForm.shift_id,
          employee_id: assignForm.employee_id || null,
          department_id: assignForm.department_id || null,
          effective_from: assignForm.effective_from,
        }),
      });
      await loadData();
      showNotice("Shift assignment saved.");
    } catch (err) {
      showError(err instanceof ApiError ? err.message : "Failed to assign shift");
    }
  };

  const handleAddHoliday = async (e: React.FormEvent) => {
    e.preventDefault();
    dismissError();
    try {
      await apiFetch("/shifts/holidays", {
        method: "POST",
        body: JSON.stringify(holidayForm),
      });
      setHolidayForm({ name: "", holiday_date: "", is_paid: true });
      await loadData();
      showNotice("Holiday added.");
    } catch (err) {
      showError(err instanceof ApiError ? err.message : "Failed to add holiday");
    }
  };

  const handleDeleteHoliday = async (holidayId: string) => {
    dismissError();
    try {
      await apiFetch(`/shifts/holidays/${holidayId}`, { method: "DELETE" });
      await loadData();
      showNotice("Holiday removed.");
    } catch (err) {
      showError(err instanceof ApiError ? err.message : "Failed to delete holiday");
    }
  };

  const createPreview = describeShiftWindow(
    shiftForm.start_time,
    shiftForm.end_time,
    shiftForm.crosses_midnight
  );
  const createEndBeforeStart = (() => {
    const s = normalizeTimeHHMM(shiftForm.start_time);
    const e = normalizeTimeHHMM(shiftForm.end_time);
    return Boolean(s && e && e < s);
  })();

  const editPreview = describeShiftWindow(
    editForm.start_time,
    editForm.end_time,
    editForm.crosses_midnight
  );
  const editEndBeforeStart = (() => {
    const s = normalizeTimeHHMM(editForm.start_time);
    const e = normalizeTimeHHMM(editForm.end_time);
    return Boolean(s && e && e < s);
  })();

  return (
    <AppShell
      title="Shifts & Schedules"
      subtitle={`Configure standard and overnight shifts in ${safeTimezone} (24-hour local time), grace periods, and assignments`}
    >
      <AlertBanners
        notice={notice}
        error={error}
        onDismissNotice={dismissNotice}
        onDismissError={dismissError}
      />

      {canManage && (
        <div className="grid lg:grid-cols-2 gap-6 mb-6">
          {/* Create Shift */}
          <form
            onSubmit={handleCreateShift}
            className="bg-white rounded-lg border border-[#D5CDBD] p-5 space-y-3"
          >
            <h2 className="text-sm font-semibold text-[#0F3D3E] flex items-center gap-2">
              <CalendarClock className="w-4 h-4" /> Create Shift
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <input
                required
                placeholder="Shift Name (e.g. Night Shift)"
                value={shiftForm.name}
                onChange={(e) => setShiftForm({ ...shiftForm, name: e.target.value })}
                className="px-3 py-2 text-sm rounded border border-[#D5CDBD]"
              />
              <select
                value={shiftForm.shift_type}
                onChange={(e) => setShiftForm({ ...shiftForm, shift_type: e.target.value })}
                className="px-3 py-2 text-sm rounded border border-[#D5CDBD]"
              >
                <option value="morning">Morning</option>
                <option value="afternoon">Afternoon</option>
                <option value="night">Night (Overnight)</option>
                <option value="general">General Office</option>
                <option value="rotating">Rotating</option>
                <option value="custom">Custom</option>
              </select>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label
                  htmlFor="create-shift-start"
                  className="block text-[11px] text-[#546A6B] mb-1"
                >
                  Start Time (24h)
                </label>
                <input
                  id="create-shift-start"
                  type="time"
                  step={60}
                  required
                  value={shiftForm.start_time}
                  onChange={(e) => updateCreateTimes(e.target.value, shiftForm.end_time)}
                  className="w-full px-3 py-2 text-sm rounded border border-[#D5CDBD]"
                />
              </div>
              <div>
                <label
                  htmlFor="create-shift-end"
                  className="block text-[11px] text-[#546A6B] mb-1"
                >
                  End Time (24h)
                </label>
                <input
                  id="create-shift-end"
                  type="time"
                  step={60}
                  required
                  value={shiftForm.end_time}
                  onChange={(e) => updateCreateTimes(shiftForm.start_time, e.target.value)}
                  className="w-full px-3 py-2 text-sm rounded border border-[#D5CDBD]"
                />
              </div>
              <div>
                <label
                  htmlFor="create-shift-grace"
                  className="block text-[11px] text-[#546A6B] mb-1"
                >
                  Grace (min)
                </label>
                <input
                  id="create-shift-grace"
                  type="number"
                  min={0}
                  max={120}
                  value={shiftForm.grace_period_minutes}
                  onChange={(e) =>
                    setShiftForm({ ...shiftForm, grace_period_minutes: Number(e.target.value) })
                  }
                  className="w-full px-3 py-2 text-sm rounded border border-[#D5CDBD]"
                />
              </div>
            </div>
            {createPreview.summary ? (
              <div className="text-xs font-mono text-[#0F3D3E] bg-[#F4F1EA] rounded px-3 py-1.5">
                {createPreview.summary}
              </div>
            ) : (
              createPreview.error && (
                <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded px-3 py-1.5">
                  {createPreview.error}
                </div>
              )
            )}
            <label className="inline-flex items-center gap-2 text-xs text-[#0F3D3E]">
              <input
                type="checkbox"
                checked={shiftForm.crosses_midnight}
                disabled={createEndBeforeStart}
                onChange={(e) =>
                  setShiftForm({ ...shiftForm, crosses_midnight: e.target.checked })
                }
              />
              Overnight shift (crosses midnight)
            </label>
            <div>
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded bg-[#FFD400] text-[#0F3D3E] text-sm font-semibold hover:bg-[#E6BF00]"
              >
                <Plus className="w-4 h-4" /> Save Shift
              </button>
            </div>
          </form>

          {/* Assign Shift */}
          <form
            onSubmit={handleAssignShift}
            className="bg-white rounded-lg border border-[#D5CDBD] p-5 space-y-3"
          >
            <h2 className="text-sm font-semibold text-[#0F3D3E]">Assign Shift</h2>
            <select
              required
              value={assignForm.shift_id}
              onChange={(e) => setAssignForm({ ...assignForm, shift_id: e.target.value })}
              className="w-full px-3 py-2 text-sm rounded border border-[#D5CDBD]"
            >
              <option value="">Select Shift...</option>
              {shifts.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.start_time.slice(0, 5)} – {s.end_time.slice(0, 5)}
                  {s.crosses_midnight ? " +1d" : ""})
                </option>
              ))}
            </select>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <select
                value={assignForm.employee_id}
                onChange={(e) =>
                  setAssignForm({ ...assignForm, employee_id: e.target.value, department_id: "" })
                }
                className="px-3 py-2 text-sm rounded border border-[#D5CDBD]"
              >
                <option value="">Individual Employee...</option>
                {employees.map((emp) => (
                  <option key={emp.id} value={emp.id}>
                    {emp.employee_code} - {emp.first_name} {emp.last_name}
                  </option>
                ))}
              </select>

              <select
                value={assignForm.department_id}
                onChange={(e) =>
                  setAssignForm({ ...assignForm, department_id: e.target.value, employee_id: "" })
                }
                className="px-3 py-2 text-sm rounded border border-[#D5CDBD]"
              >
                <option value="">Or Department...</option>
                {departments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center gap-3">
              <input
                type="date"
                required
                value={assignForm.effective_from}
                onChange={(e) =>
                  setAssignForm({ ...assignForm, effective_from: e.target.value })
                }
                className="px-3 py-2 text-sm rounded border border-[#D5CDBD]"
              />
              <button
                type="submit"
                className="px-4 py-2 rounded bg-[#0F3D3E] text-white text-sm font-semibold hover:bg-[#165254]"
              >
                Assign
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Shifts Table */}
      <div className="bg-white rounded-lg border border-[#D5CDBD] overflow-hidden mb-6">
        <div className="px-5 py-3 border-b border-[#D5CDBD] font-semibold text-sm text-[#0F3D3E]">
          Configured Shifts
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-[#F4F1EA] text-xs uppercase text-[#0F3D3E]">
              <tr>
                <th className="text-left px-5 py-3">Name</th>
                <th className="text-left px-5 py-3">Type</th>
                <th className="text-left px-5 py-3">Window (24h)</th>
                <th className="text-left px-5 py-3">Overnight</th>
                <th className="text-left px-5 py-3">Grace Period</th>
                {canManage && <th className="text-right px-5 py-3">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EAE5DC]">
              {shifts.map((s) => (
                <tr key={s.id} className="hover:bg-[#FAF9F6]">
                  <td className="px-5 py-3 font-medium text-[#0F3D3E]">{s.name}</td>
                  <td className="px-5 py-3 capitalize">{s.shift_type}</td>
                  <td className="px-5 py-3 font-mono text-xs whitespace-nowrap">
                    {s.start_time.slice(0, 5)} – {s.end_time.slice(0, 5)}
                    {s.crosses_midnight ? " (+1d)" : ""}
                  </td>
                  <td className="px-5 py-3">{s.crosses_midnight ? "Yes (Next Day)" : "No"}</td>
                  <td className="px-5 py-3">{s.grace_period_minutes} min</td>
                  {canManage && (
                    <td className="px-5 py-3 text-right whitespace-nowrap">
                      <button
                        type="button"
                        aria-label={`Edit ${s.name}`}
                        onClick={() => openEditModal(s)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#0F3D3E] text-[#0F3D3E] text-xs font-semibold hover:bg-[#F4F1EA]"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        Edit
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Assignments Table */}
      <div className="bg-white rounded-lg border border-[#D5CDBD] overflow-hidden mb-6">
        <div className="px-5 py-3 border-b border-[#D5CDBD] font-semibold text-sm text-[#0F3D3E]">
          Shift Assignments
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-[#F4F1EA] text-xs uppercase text-[#0F3D3E]">
              <tr>
                <th className="text-left px-5 py-3">Shift</th>
                <th className="text-left px-5 py-3">Target</th>
                <th className="text-left px-5 py-3">Effective From</th>
                <th className="text-left px-5 py-3">Effective To</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EAE5DC]">
              {assignments.map((a) => (
                <tr key={a.id}>
                  <td className="px-5 py-3 font-medium">{a.shift_name}</td>
                  <td className="px-5 py-3">
                    {a.employee_name || (a.department_name ? `Dept: ${a.department_name}` : "—")}
                  </td>
                  <td className="px-5 py-3">{a.effective_from}</td>
                  <td className="px-5 py-3">{a.effective_to || "Ongoing"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Organization Holidays */}
      <div className="bg-white rounded-lg border border-[#D5CDBD] p-5 space-y-4">
        <h2 className="text-sm font-semibold text-[#0F3D3E] flex items-center gap-2">
          <CalendarDays className="w-4 h-4" /> Organization Holidays
        </h2>

        {canManage && (
          <form onSubmit={handleAddHoliday} className="grid sm:grid-cols-12 gap-3 items-center">
            <input
              required
              placeholder="Holiday Name (e.g. Ethiopian New Year)"
              value={holidayForm.name}
              onChange={(e) => setHolidayForm({ ...holidayForm, name: e.target.value })}
              className="sm:col-span-5 px-3 py-2 text-sm rounded border border-[#D5CDBD]"
            />
            <input
              type="date"
              required
              value={holidayForm.holiday_date}
              onChange={(e) =>
                setHolidayForm({ ...holidayForm, holiday_date: e.target.value })
              }
              className="sm:col-span-3 px-3 py-2 text-sm rounded border border-[#D5CDBD]"
            />
            <label className="sm:col-span-2 inline-flex items-center gap-2 text-xs text-[#0F3D3E]">
              <input
                type="checkbox"
                checked={holidayForm.is_paid}
                onChange={(e) =>
                  setHolidayForm({ ...holidayForm, is_paid: e.target.checked })
                }
              />
              Paid Holiday
            </label>
            <button
              type="submit"
              className="sm:col-span-2 px-4 py-2 rounded bg-[#FFD400] text-[#0F3D3E] text-sm font-semibold hover:bg-[#E6BF00]"
            >
              Add Holiday
            </button>
          </form>
        )}

        <table className="w-full text-sm">
          <thead className="bg-[#F4F1EA] text-xs uppercase text-[#0F3D3E]">
            <tr>
              <th className="text-left px-4 py-2">Date</th>
              <th className="text-left px-4 py-2">Holiday</th>
              <th className="text-left px-4 py-2">Paid</th>
              {canManage && <th className="text-right px-4 py-2">Action</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-[#EAE5DC]">
            {holidays.length === 0 ? (
              <tr>
                <td
                  colSpan={canManage ? 4 : 3}
                  className="px-4 py-4 text-center text-xs text-[#546A6B]"
                >
                  No holidays recorded yet.
                </td>
              </tr>
            ) : (
              holidays.map((h) => (
                <tr key={h.id}>
                  <td className="px-4 py-2.5 font-mono text-xs">{h.holiday_date}</td>
                  <td className="px-4 py-2.5 font-medium">{h.name}</td>
                  <td className="px-4 py-2.5 text-xs">{h.is_paid ? "Paid" : "Unpaid"}</td>
                  {canManage && (
                    <td className="px-4 py-2.5 text-right">
                      <button
                        type="button"
                        onClick={() => handleDeleteHoliday(h.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-red-200 text-red-700 text-xs hover:bg-red-50"
                      >
                        <Trash2 className="w-3.5 h-3.5" /> Remove
                      </button>
                    </td>
                  )}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Edit Shift Modal (only mounted when editing so Assign Shift form index stays stable) */}
      {editingShift && canManage && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-[#D5CDBD] max-w-md w-full p-6 shadow-xl">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-base font-bold text-[#0F3D3E]">Edit Shift</h2>
              <button
                type="button"
                aria-label="Close edit shift modal"
                onClick={() => setEditingShift(null)}
                className="text-[#546A6B] hover:text-[#0F3D3E]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {editError && (
              <div
                role="alert"
                className="mb-3 p-2.5 rounded bg-red-50 border border-red-200 text-xs text-red-800"
              >
                {editError}
              </div>
            )}
            <form onSubmit={handleUpdateShift} className="space-y-3">
              <div>
                <label
                  htmlFor="edit-shift-name"
                  className="block text-xs font-medium text-[#546A6B] mb-1"
                >
                  Shift Name
                </label>
                <input
                  id="edit-shift-name"
                  required
                  value={editForm.name}
                  onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
                  className="w-full px-3 py-2 text-sm rounded border border-[#D5CDBD]"
                />
              </div>
              <div>
                <label
                  htmlFor="edit-shift-type"
                  className="block text-xs font-medium text-[#546A6B] mb-1"
                >
                  Shift Type
                </label>
                <select
                  id="edit-shift-type"
                  value={editForm.shift_type}
                  onChange={(e) => setEditForm({ ...editForm, shift_type: e.target.value })}
                  className="w-full px-3 py-2 text-sm rounded border border-[#D5CDBD]"
                >
                  <option value="morning">Morning</option>
                  <option value="afternoon">Afternoon</option>
                  <option value="night">Night (Overnight)</option>
                  <option value="general">General Office</option>
                  <option value="rotating">Rotating</option>
                  <option value="custom">Custom</option>
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="edit-shift-start"
                    className="block text-xs font-medium text-[#546A6B] mb-1"
                  >
                    Start Time (24h)
                  </label>
                  <input
                    id="edit-shift-start"
                    type="time"
                    step={60}
                    required
                    value={editForm.start_time}
                    onChange={(e) => updateEditTimes(e.target.value, editForm.end_time)}
                    className="w-full px-3 py-2 text-sm rounded border border-[#D5CDBD]"
                  />
                </div>
                <div>
                  <label
                    htmlFor="edit-shift-end"
                    className="block text-xs font-medium text-[#546A6B] mb-1"
                  >
                    End Time (24h)
                  </label>
                  <input
                    id="edit-shift-end"
                    type="time"
                    step={60}
                    required
                    value={editForm.end_time}
                    onChange={(e) => updateEditTimes(editForm.start_time, e.target.value)}
                    className="w-full px-3 py-2 text-sm rounded border border-[#D5CDBD]"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="edit-shift-grace"
                    className="block text-xs font-medium text-[#546A6B] mb-1"
                  >
                    Grace Period (min)
                  </label>
                  <input
                    id="edit-shift-grace"
                    type="number"
                    min={0}
                    max={120}
                    value={editForm.grace_period_minutes}
                    onChange={(e) =>
                      setEditForm({
                        ...editForm,
                        grace_period_minutes: Number(e.target.value),
                      })
                    }
                    className="w-full px-3 py-2 text-sm rounded border border-[#D5CDBD]"
                  />
                </div>
                <div>
                  <label
                    htmlFor="edit-shift-expected"
                    className="block text-xs font-medium text-[#546A6B] mb-1"
                  >
                    Expected Work (min)
                  </label>
                  <input
                    id="edit-shift-expected"
                    type="number"
                    min={60}
                    max={1440}
                    value={editForm.expected_work_minutes}
                    onChange={(e) =>
                      setEditForm({
                        ...editForm,
                        expected_work_minutes: Number(e.target.value),
                      })
                    }
                    className="w-full px-3 py-2 text-sm rounded border border-[#D5CDBD]"
                  />
                </div>
              </div>
              {editPreview.summary ? (
                <div className="text-xs font-mono text-[#0F3D3E] bg-[#F4F1EA] rounded px-3 py-1.5">
                  {editPreview.summary}
                </div>
              ) : (
                editPreview.error && (
                  <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded px-3 py-1.5">
                    {editPreview.error}
                  </div>
                )
              )}
              <label className="inline-flex items-center gap-2 text-xs text-[#0F3D3E]">
                <input
                  type="checkbox"
                  checked={editForm.crosses_midnight}
                  disabled={editEndBeforeStart}
                  onChange={(e) =>
                    setEditForm({ ...editForm, crosses_midnight: e.target.checked })
                  }
                />
                Overnight shift (crosses midnight)
              </label>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingShift(null)}
                  className="px-4 py-2 rounded border border-[#C9C0B1] text-xs font-medium text-[#0F3D3E]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingEdit}
                  className="px-4 py-2 rounded bg-[#FFD400] text-[#0F3D3E] text-xs font-semibold hover:bg-[#E6BF00] disabled:opacity-60"
                >
                  {savingEdit ? "Saving..." : "Save Changes"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </AppShell>
  );
}
