"use client";

import React, { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Clock, Link2, X } from "lucide-react";
import { AppShell } from "@/components/ui/AppShell";
import { AlertBanners, useAutoDismissNotice } from "@/components/ui/NoticeBanner";
import { StatusBadge } from "@/components/ui/StatusBadge";
import { ApiError, apiFetch } from "@/lib/api";
import { useAuth } from "@/lib/auth-context";
import {
  formatTimeInTimezone,
  resolveLocalInputToUtc,
  resolveSafeTimezone,
} from "@/lib/timezone";

interface AttendanceSession {
  id: string;
  employee_id: string;
  employee_code: string;
  employee_name: string;
  department_name: string | null;
  shift_id: string | null;
  shift_name: string | null;
  work_date: string;
  check_in_at: string;
  check_out_at: string | null;
  status: string;
  is_open: boolean;
  is_unlinked: boolean;
  is_stale_open: boolean;
  gross_minutes: number;
  break_minutes: number;
  net_minutes: number;
  overtime_minutes: number;
  late_minutes: number;
}

interface ShiftOption {
  id: string;
  name: string;
  start_time: string;
  end_time: string;
  crosses_midnight: boolean;
  is_active: boolean;
}

export default function AttendanceRecordsPage() {
  const { user, hasPermission } = useAuth();
  const orgTimezone = user?.organization_timezone;
  const safeTimezone = resolveSafeTimezone(orgTimezone);
  const canResolve = hasPermission("attendance:correct_approve");

  const [sessions, setSessions] = useState<AttendanceSession[]>([]);
  const [shifts, setShifts] = useState<ShiftOption[]>([]);
  const [workDate, setWorkDate] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [staleOnly, setStaleOnly] = useState(false);
  const [unlinkedOnly, setUnlinkedOnly] = useState(false);

  const [resolvingSession, setResolvingSession] = useState<AttendanceSession | null>(null);
  const [resolveDate, setResolveDate] = useState("");
  const [resolveTime, setResolveTime] = useState("17:00");
  const [resolveReason, setResolveReason] = useState("");
  const [submittingResolve, setSubmittingResolve] = useState(false);

  const [assigningSession, setAssigningSession] = useState<AttendanceSession | null>(null);
  const [selectedShiftId, setSelectedShiftId] = useState("");
  const [assignReason, setAssignReason] = useState("");
  const [submittingAssign, setSubmittingAssign] = useState(false);

  const { notice, error, showNotice, showError, dismissNotice, dismissError } =
    useAutoDismissNotice(4500);

  const buildQueryString = useCallback(() => {
    const params = new URLSearchParams({ limit: "150" });
    if (workDate) params.set("work_date", workDate);
    if (statusFilter) params.set("status", statusFilter);
    if (staleOnly) params.set("stale_only", "true");
    if (unlinkedOnly) params.set("unlinked_only", "true");
    return params.toString();
  }, [workDate, statusFilter, staleOnly, unlinkedOnly]);

  const reloadSessions = useCallback(async () => {
    const data = await apiFetch<AttendanceSession[]>(
      `/attendance/sessions?${buildQueryString()}`
    );
    setSessions(data);
  }, [buildQueryString]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const data = await apiFetch<AttendanceSession[]>(
          `/attendance/sessions?${buildQueryString()}`
        );
        if (!cancelled) setSessions(data);
      } catch (err) {
        if (!cancelled) {
          showError(err instanceof ApiError ? err.message : "Failed to load records");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [buildQueryString, showError]);

  useEffect(() => {
    if (!canResolve) return;
    let cancelled = false;
    (async () => {
      try {
        const rows = await apiFetch<ShiftOption[]>("/shifts");
        if (!cancelled) {
          setShifts(rows.filter((s) => s.is_active));
        }
      } catch {
        if (!cancelled) setShifts([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [canResolve]);

  const openResolveModal = (session: AttendanceSession) => {
    setResolvingSession(session);
    setResolveDate(session.work_date);
    setResolveTime("17:00");
    setResolveReason("");
  };

  const handleResolveSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resolvingSession) return;

    const trimmedReason = resolveReason.trim();
    if (!trimmedReason) {
      showError("Resolution reason is required.");
      return;
    }

    const resolution = resolveLocalInputToUtc(resolveDate, resolveTime, orgTimezone);
    if (!resolution.utcIso) {
      showError(resolution.errorMessage ?? "Please enter a valid check-out date and time.");
      return;
    }

    setSubmittingResolve(true);
    try {
      await apiFetch(`/attendance/sessions/${resolvingSession.id}/resolve`, {
        method: "POST",
        body: JSON.stringify({
          check_out_at: resolution.utcIso,
          reason: trimmedReason,
        }),
      });
      setResolvingSession(null);
      await reloadSessions();
      showNotice(
        `Resolved open session for ${resolvingSession.employee_name} (${resolvingSession.work_date}).`
      );
    } catch (err) {
      showError(err instanceof ApiError ? err.message : "Failed to resolve attendance session");
    } finally {
      setSubmittingResolve(false);
    }
  };

  const openAssignModal = (session: AttendanceSession) => {
    setAssigningSession(session);
    setSelectedShiftId(shifts[0]?.id ?? "");
    setAssignReason("");
  };

  const handleAssignSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!assigningSession) return;

    if (!selectedShiftId) {
      showError("Please select a shift to assign.");
      return;
    }
    const trimmedReason = assignReason.trim();
    if (!trimmedReason) {
      showError("Review reason is required.");
      return;
    }

    setSubmittingAssign(true);
    try {
      await apiFetch(`/attendance/sessions/${assigningSession.id}/assign-shift`, {
        method: "POST",
        body: JSON.stringify({
          shift_id: selectedShiftId,
          reason: trimmedReason,
        }),
      });
      setAssigningSession(null);
      await reloadSessions();
      showNotice(
        `Assigned shift and recalculated attendance for ${assigningSession.employee_name}.`
      );
    } catch (err) {
      showError(err instanceof ApiError ? err.message : "Failed to assign shift to session");
    } finally {
      setSubmittingAssign(false);
    }
  };

  const staleOpenCount = sessions.filter((s) => s.is_stale_open).length;
  const resolvePreview =
    resolvingSession && resolveDate && resolveTime
      ? resolveLocalInputToUtc(resolveDate, resolveTime, orgTimezone)
      : null;

  return (
    <AppShell
      title="Attendance Records"
      subtitle={`Attendance sessions displayed in ${safeTimezone} with manager recovery and shift review`}
    >
      <AlertBanners
        notice={notice}
        error={error}
        onDismissNotice={dismissNotice}
        onDismissError={dismissError}
      />

      {canResolve && staleOpenCount > 0 && (
        <div className="mb-4 p-3.5 rounded-lg bg-amber-50 border border-amber-300 text-amber-950 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 font-medium">
            <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
            <span>
              <strong>{staleOpenCount}</strong> stale open{" "}
              {staleOpenCount === 1 ? "session" : "sessions"} from prior work dates displayed below. Resolve missing check-outs so employees can check in again.
            </span>
          </div>
          {!staleOnly && (
            <button
              type="button"
              onClick={() => setStaleOnly(true)}
              className="px-3 py-1 rounded bg-[#0F3D3E] text-white font-semibold hover:bg-[#165254]"
            >
              Filter Stale Open
            </button>
          )}
        </div>
      )}

      <div className="bg-white rounded-lg border border-[#D5CDBD] p-4 mb-6 flex flex-wrap gap-4 items-end">
        <div>
          <label className="block text-[11px] text-[#546A6B] mb-1">Work Date</label>
          <input
            type="date"
            value={workDate}
            onChange={(e) => setWorkDate(e.target.value)}
            className="px-3 py-2 text-sm rounded border border-[#D5CDBD]"
          />
        </div>
        <div>
          <label className="block text-[11px] text-[#546A6B] mb-1">Status</label>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="px-3 py-2 text-sm rounded border border-[#D5CDBD]"
          >
            <option value="">All Statuses</option>
            <option value="on_time">On Time</option>
            <option value="present">Present</option>
            <option value="late">Late</option>
            <option value="early_departure">Early Departure</option>
            <option value="overtime">Overtime</option>
            <option value="incomplete">Incomplete</option>
          </select>
        </div>
        <label className="inline-flex items-center gap-2 text-xs font-medium text-[#0F3D3E] pb-2 cursor-pointer">
          <input
            type="checkbox"
            checked={staleOnly}
            onChange={(e) => setStaleOnly(e.target.checked)}
          />
          Stale Open Only
        </label>
        <label className="inline-flex items-center gap-2 text-xs font-medium text-[#0F3D3E] pb-2 cursor-pointer">
          <input
            type="checkbox"
            checked={unlinkedOnly}
            onChange={(e) => setUnlinkedOnly(e.target.checked)}
          />
          Unassigned Shift Only
        </label>
      </div>

      <div className="bg-white rounded-lg border border-[#D5CDBD] overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-[#F4F1EA] text-xs uppercase text-[#0F3D3E]">
              <tr>
                <th className="text-left px-4 py-3">Date</th>
                <th className="text-left px-4 py-3">Employee</th>
                <th className="text-left px-4 py-3">Department</th>
                <th className="text-left px-4 py-3">Shift</th>
                <th className="text-left px-4 py-3">Check In</th>
                <th className="text-left px-4 py-3">Check Out</th>
                <th className="text-left px-4 py-3">Net / Break</th>
                <th className="text-left px-4 py-3">Overtime</th>
                <th className="text-left px-4 py-3">Status</th>
                {canResolve && <th className="text-right px-4 py-3">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EAE5DC]">
              {sessions.length === 0 ? (
                <tr>
                  <td
                    colSpan={canResolve ? 10 : 9}
                    className="px-4 py-8 text-center text-xs text-[#546A6B]"
                  >
                    No attendance records match your filters.
                  </td>
                </tr>
              ) : (
                sessions.map((s) => {
                  const isOwnSession =
                    Boolean(user?.employee_id) && s.employee_id === user?.employee_id;
                  return (
                    <tr
                      key={s.id}
                      className={`hover:bg-[#FAF9F6] ${s.is_stale_open ? "bg-amber-50/40" : ""}`}
                    >
                      <td className="px-4 py-3 font-medium whitespace-nowrap">{s.work_date}</td>
                      <td className="px-4 py-3">
                        <div className="font-medium text-[#0F3D3E]">{s.employee_name}</div>
                        <div className="text-xs text-[#546A6B]">{s.employee_code}</div>
                      </td>
                      <td className="px-4 py-3 text-[#546A6B]">
                        {s.department_name || "Unassigned"}
                      </td>
                      <td className="px-4 py-3">
                        {s.shift_name ? (
                          <span className="text-[#0F3D3E]">{s.shift_name}</span>
                        ) : (
                          <span className="inline-flex items-center px-2 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 text-xs font-medium">
                            Unassigned
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        {formatTimeInTimezone(s.check_in_at, orgTimezone)}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        {s.check_out_at ? (
                          formatTimeInTimezone(s.check_out_at, orgTimezone)
                        ) : s.is_stale_open ? (
                          <span className="inline-flex items-center px-2 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-300 text-xs font-semibold">
                            Stale Open
                          </span>
                        ) : (
                          <span className="inline-flex items-center px-2 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 text-xs font-medium">
                            Active
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs whitespace-nowrap">
                        {(s.net_minutes / 60).toFixed(2)}h net ({s.break_minutes}m break)
                      </td>
                      <td className="px-4 py-3 text-xs whitespace-nowrap">{s.overtime_minutes}m</td>
                      <td className="px-4 py-3">
                        <StatusBadge status={s.status} />
                      </td>
                      {canResolve && (
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center justify-end gap-2">
                            {s.is_open && !isOwnSession && (
                              <button
                                type="button"
                                onClick={() => openResolveModal(s)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#FFD400] text-[#0F3D3E] text-xs font-semibold hover:bg-[#E6BF00]"
                              >
                                <Clock className="w-3.5 h-3.5" />
                                Resolve
                              </button>
                            )}
                            {s.is_unlinked && !isOwnSession && (
                              <button
                                type="button"
                                onClick={() => openAssignModal(s)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#0F3D3E] text-[#0F3D3E] text-xs font-semibold hover:bg-[#F4F1EA]"
                              >
                                <Link2 className="w-3.5 h-3.5" />
                                Assign Shift
                              </button>
                            )}
                          </div>
                        </td>
                      )}
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Resolve Open Session Modal */}
      {resolvingSession && canResolve && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-[#D5CDBD] max-w-md w-full p-6 shadow-xl">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-base font-bold text-[#0F3D3E]">Resolve Open Session</h2>
              <button
                type="button"
                aria-label="Close resolve modal"
                onClick={() => setResolvingSession(null)}
                className="text-[#546A6B] hover:text-[#0F3D3E]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="mb-4 p-3 rounded bg-[#F4F1EA] text-xs text-[#0F3D3E] space-y-1">
              <div>
                <strong>{resolvingSession.employee_name}</strong> ({resolvingSession.employee_code})
              </div>
              <div>
                Work Date: <strong>{resolvingSession.work_date}</strong> • Check In:{" "}
                <strong>{formatTimeInTimezone(resolvingSession.check_in_at, orgTimezone)}</strong>
              </div>
              <div className="text-[#546A6B]">Organization Timezone: {safeTimezone}</div>
            </div>
            <form onSubmit={handleResolveSubmit} className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="resolve-checkout-date"
                    className="block text-xs font-medium text-[#546A6B] mb-1"
                  >
                    Check-Out Date
                  </label>
                  <input
                    id="resolve-checkout-date"
                    type="date"
                    required
                    value={resolveDate}
                    onChange={(e) => setResolveDate(e.target.value)}
                    className="w-full px-3 py-2 text-sm rounded border border-[#D5CDBD]"
                  />
                </div>
                <div>
                  <label
                    htmlFor="resolve-checkout-time"
                    className="block text-xs font-medium text-[#546A6B] mb-1"
                  >
                    Check-Out Time ({safeTimezone})
                  </label>
                  <input
                    id="resolve-checkout-time"
                    type="time"
                    required
                    value={resolveTime}
                    onChange={(e) => setResolveTime(e.target.value)}
                    className="w-full px-3 py-2 text-sm rounded border border-[#D5CDBD]"
                  />
                </div>
              </div>
              {resolvePreview?.errorMessage && (
                <div
                  role="alert"
                  className="p-2.5 rounded bg-red-50 border border-red-200 text-xs text-red-800"
                >
                  {resolvePreview.errorMessage}
                </div>
              )}
              {resolvePreview?.isAmbiguousDst && (
                <div className="p-2.5 rounded bg-amber-50 border border-amber-200 text-xs text-amber-900">
                  Repeated DST fall-back time in {safeTimezone}; deterministic policy uses the first
                  occurrence ({resolvePreview.resolvedOffsetLabel ?? "earliest UTC"}).
                </div>
              )}
              <div>
                <label
                  htmlFor="resolve-reason"
                  className="block text-xs font-medium text-[#546A6B] mb-1"
                >
                  Resolution Reason
                </label>
                <textarea
                  id="resolve-reason"
                  required
                  rows={3}
                  value={resolveReason}
                  onChange={(e) => setResolveReason(e.target.value)}
                  placeholder="Explain the verified check-out time..."
                  className="w-full px-3 py-2 text-sm rounded border border-[#D5CDBD]"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setResolvingSession(null)}
                  className="px-4 py-2 rounded border border-[#C9C0B1] text-xs font-medium text-[#0F3D3E]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingResolve}
                  className="px-4 py-2 rounded bg-[#FFD400] text-[#0F3D3E] text-xs font-semibold hover:bg-[#E6BF00] disabled:opacity-60"
                >
                  {submittingResolve ? "Resolving..." : "Confirm Resolution"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Review / Assign Shift Modal */}
      {assigningSession && canResolve && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-[#D5CDBD] max-w-md w-full p-6 shadow-xl">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-base font-bold text-[#0F3D3E]">Review Unassigned Session</h2>
              <button
                type="button"
                aria-label="Close assign modal"
                onClick={() => setAssigningSession(null)}
                className="text-[#546A6B] hover:text-[#0F3D3E]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="mb-4 p-3 rounded bg-[#F4F1EA] text-xs text-[#0F3D3E] space-y-1">
              <div>
                <strong>{assigningSession.employee_name}</strong> ({assigningSession.employee_code})
              </div>
              <div>
                Work Date: <strong>{assigningSession.work_date}</strong> • Check In:{" "}
                <strong>{formatTimeInTimezone(assigningSession.check_in_at, orgTimezone)}</strong>
              </div>
            </div>
            <form onSubmit={handleAssignSubmit} className="space-y-3">
              <div>
                <label
                  htmlFor="assign-shift-select"
                  className="block text-xs font-medium text-[#546A6B] mb-1"
                >
                  Assigned Shift
                </label>
                <select
                  id="assign-shift-select"
                  required
                  value={selectedShiftId}
                  onChange={(e) => setSelectedShiftId(e.target.value)}
                  className="w-full px-3 py-2 text-sm rounded border border-[#D5CDBD]"
                >
                  <option value="">Select shift...</option>
                  {shifts.map((sh) => (
                    <option key={sh.id} value={sh.id}>
                      {sh.name} ({sh.start_time.slice(0, 5)} - {sh.end_time.slice(0, 5)}
                      {sh.crosses_midnight ? " +1d" : ""})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label
                  htmlFor="assign-reason"
                  className="block text-xs font-medium text-[#546A6B] mb-1"
                >
                  Review Reason
                </label>
                <textarea
                  id="assign-reason"
                  required
                  rows={3}
                  value={assignReason}
                  onChange={(e) => setAssignReason(e.target.value)}
                  placeholder="Document why this unlinked session is being linked..."
                  className="w-full px-3 py-2 text-sm rounded border border-[#D5CDBD]"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setAssigningSession(null)}
                  className="px-4 py-2 rounded border border-[#C9C0B1] text-xs font-medium text-[#0F3D3E]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingAssign || shifts.length === 0}
                  className="px-4 py-2 rounded bg-[#0F3D3E] text-white text-xs font-semibold hover:bg-[#165254] disabled:opacity-60"
                >
                  {submittingAssign ? "Assigning..." : "Assign & Recalculate"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </AppShell>
  );
}
