"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Check, Search, X } from "lucide-react";
import { AppShell } from "@/components/ui/AppShell";
import { AlertBanners, useAutoDismissNotice } from "@/components/ui/NoticeBanner";
import { StatusBadge } from "@/components/ui/StatusBadge";
import { ApiError, apiFetch } from "@/lib/api";
import { useAuth } from "@/lib/auth-context";

interface LeaveType {
  id: string;
  name: string;
  is_active?: boolean;
}

interface EmployeeOption {
  id: string;
  employee_code: string;
  first_name: string;
  last_name: string;
  department_name: string | null;
  employment_status: string;
}

interface LeaveRequest {
  id: string;
  employee_id: string;
  employee_name: string;
  employee_code: string;
  department_name: string | null;
  leave_type_id: string;
  leave_type_name: string;
  start_date: string;
  end_date: string;
  reason: string;
  status: string;
  reviewer_comment: string | null;
}

export default function LeavePage() {
  const { user, hasPermission } = useAuth();
  const canAssignEmployee =
    hasPermission("leave:approve") ||
    hasPermission("leave:view_all") ||
    hasPermission("leave:view_department");
  const canReadEmployees = hasPermission("employee:read");
  const canSubmitForm = hasPermission("leave:request") || hasPermission("leave:approve");
  const canApprove = hasPermission("leave:approve");

  const [types, setTypes] = useState<LeaveType[]>([]);
  const [requests, setRequests] = useState<LeaveRequest[]>([]);
  const [employees, setEmployees] = useState<EmployeeOption[]>([]);
  const [totalActiveEmployees, setTotalActiveEmployees] = useState(0);
  const [employeeSearch, setEmployeeSearch] = useState("");
  const [loadingEmployees, setLoadingEmployees] = useState(false);

  const [form, setForm] = useState({
    employee_id: "",
    leave_type_id: "",
    start_date: "",
    end_date: "",
    reason: "",
  });
  const [submitting, setSubmitting] = useState(false);

  const { notice, error, showNotice, showError, dismissNotice, dismissError } =
    useAutoDismissNotice(4500);

  const loadLeaveData = useCallback(async () => {
    try {
      const [t, r] = await Promise.all([
        apiFetch<LeaveType[]>("/leave/types"),
        apiFetch<LeaveRequest[]>("/leave/requests"),
      ]);
      const activeTypes = t.filter((lt) => lt.is_active !== false);
      setTypes(activeTypes);
      setRequests(r);
      if (activeTypes.length > 0) {
        setForm((prev) =>
          prev.leave_type_id ? prev : { ...prev, leave_type_id: activeTypes[0].id }
        );
      }
    } catch (err) {
      showError(err instanceof ApiError ? err.message : "Failed to load leave requests");
    }
  }, [showError]);

  const loadEmployees = useCallback(
    async (searchTerm = "") => {
      if (!canAssignEmployee || !canReadEmployees) return;
      setLoadingEmployees(true);
      try {
        const params = new URLSearchParams({
          employment_status: "active",
          page_size: "200",
        });
        if (searchTerm.trim()) {
          params.set("search", searchTerm.trim());
        }
        const empData = await apiFetch<{ items: EmployeeOption[]; total: number }>(
          `/employees?${params.toString()}`
        );
        setEmployees(empData.items);
        if (!searchTerm.trim()) {
          setTotalActiveEmployees(empData.total);
        }
      } catch (err) {
        showError(err instanceof ApiError ? err.message : "Failed to load active employees");
      } finally {
        setLoadingEmployees(false);
      }
    },
    [canAssignEmployee, canReadEmployees, showError]
  );

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [t, r] = await Promise.all([
          apiFetch<LeaveType[]>("/leave/types"),
          apiFetch<LeaveRequest[]>("/leave/requests"),
        ]);
        const activeTypes = t.filter((lt) => lt.is_active !== false);
        if (!cancelled) {
          setTypes(activeTypes);
          setRequests(r);
          if (activeTypes.length > 0) {
            setForm((prev) =>
              prev.leave_type_id ? prev : { ...prev, leave_type_id: activeTypes[0].id }
            );
          }
        }
        if (canAssignEmployee && canReadEmployees) {
          const empData = await apiFetch<{ items: EmployeeOption[]; total: number }>(
            "/employees?employment_status=active&page_size=200"
          );
          if (!cancelled) {
            setEmployees(empData.items);
            setTotalActiveEmployees(empData.total);
          }
        }
      } catch (err) {
        if (!cancelled) {
          showError(err instanceof ApiError ? err.message : "Failed to load leave management data");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [canAssignEmployee, canReadEmployees, showError]);

  // If the org has more than 200 active employees, query the backend when searching
  useEffect(() => {
    if (!canAssignEmployee || !canReadEmployees || totalActiveEmployees <= 200) return;
    const handle = setTimeout(() => {
      void loadEmployees(employeeSearch);
    }, 250);
    return () => clearTimeout(handle);
  }, [canAssignEmployee, canReadEmployees, employeeSearch, loadEmployees, totalActiveEmployees]);

  const filteredEmployees = useMemo(() => {
    const q = employeeSearch.trim().toLowerCase();
    if (!q) return employees;
    return employees.filter((emp) => {
      const fullName = `${emp.first_name} ${emp.last_name}`.toLowerCase();
      return (
        fullName.includes(q) ||
        emp.employee_code.toLowerCase().includes(q) ||
        (emp.department_name?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [employees, employeeSearch]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    dismissError();

    if (canAssignEmployee && !form.employee_id) {
      showError("Please select an employee for the leave record.");
      return;
    }
    if (!form.leave_type_id) {
      showError("Please select a leave type.");
      return;
    }
    if (!form.start_date || !form.end_date) {
      showError("Both Start Date and End Date are required.");
      return;
    }
    if (form.end_date < form.start_date) {
      showError("End Date cannot be earlier than Start Date.");
      return;
    }
    const trimmedReason = form.reason.trim();
    if (trimmedReason.length < 3) {
      showError("Reason must be at least 3 characters.");
      return;
    }

    const selectedEmp = employees.find((emp) => emp.id === form.employee_id);
    setSubmitting(true);
    try {
      const payload: {
        employee_id?: string;
        leave_type_id: string;
        start_date: string;
        end_date: string;
        reason: string;
      } = {
        leave_type_id: form.leave_type_id,
        start_date: form.start_date,
        end_date: form.end_date,
        reason: trimmedReason,
      };
      if (canAssignEmployee) {
        payload.employee_id = form.employee_id;
      }

      await apiFetch("/leave/requests", {
        method: "POST",
        body: JSON.stringify(payload),
      });

      const submittedRange = `${form.start_date} – ${form.end_date}`;
      setForm((prev) => ({
        ...prev,
        employee_id: "",
        start_date: "",
        end_date: "",
        reason: "",
      }));
      await loadLeaveData();
      showNotice(
        selectedEmp
          ? `Submitted leave request for ${selectedEmp.first_name} ${selectedEmp.last_name} (${submittedRange}).`
          : `Submitted leave request (${submittedRange}).`
      );
    } catch (err) {
      showError(err instanceof ApiError ? err.message : "Failed to submit leave request");
    } finally {
      setSubmitting(false);
    }
  };

  const handleReview = async (id: string, status: "approved" | "rejected") => {
    dismissError();
    try {
      await apiFetch(`/leave/requests/${id}/review`, {
        method: "PATCH",
        body: JSON.stringify({ status }),
      });
      await loadLeaveData();
      showNotice(`Leave request ${status}.`);
    } catch (err) {
      showError(err instanceof ApiError ? err.message : "Review failed");
    }
  };

  const noActiveEmployees = canAssignEmployee && canReadEmployees && totalActiveEmployees === 0;

  return (
    <AppShell
      title="Leave Management"
      subtitle="Create, review, and manage organization employee leave records"
    >
      <AlertBanners
        notice={notice}
        error={error}
        onDismissNotice={dismissNotice}
        onDismissError={dismissError}
      />

      {canSubmitForm && (
        <form
          onSubmit={handleSubmit}
          noValidate
          className="bg-white rounded-lg border border-[#D5CDBD] p-5 mb-6 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-[#0F3D3E]">
              {canAssignEmployee ? "Create Leave Request" : "Request Leave"}
            </h2>
            {canAssignEmployee && (
              <span className="text-xs text-[#546A6B]">
                New requests are submitted as <strong>Pending</strong> for review.
              </span>
            )}
          </div>

          {noActiveEmployees && (
            <div className="p-3 rounded bg-amber-50 border border-amber-200 text-xs text-amber-900">
              No active employees exist in your organization yet. Register an active employee before creating a leave request.
            </div>
          )}

          <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {canAssignEmployee && (
              <div className="sm:col-span-2 lg:col-span-1 space-y-1.5">
                <label
                  htmlFor="leave-employee-select"
                  className="block text-xs font-medium text-[#0F3D3E]"
                >
                  Employee <span className="text-red-600">*</span>
                </label>
                {!noActiveEmployees && (
                  <div className="relative mb-1.5">
                    <Search className="w-3.5 h-3.5 text-[#546A6B] absolute left-2.5 top-2.5" />
                    <input
                      id="leave-employee-search"
                      type="text"
                      aria-label="Search employee by name or ID"
                      placeholder="Search by name or ID..."
                      value={employeeSearch}
                      onChange={(e) => setEmployeeSearch(e.target.value)}
                      className="w-full pl-8 pr-3 py-1.5 text-xs rounded border border-[#D5CDBD]"
                    />
                  </div>
                )}
                <select
                  id="leave-employee-select"
                  required
                  value={form.employee_id}
                  disabled={noActiveEmployees || loadingEmployees}
                  onChange={(e) => setForm({ ...form, employee_id: e.target.value })}
                  className="w-full px-3 py-2 text-sm rounded border border-[#D5CDBD] disabled:bg-[#F4F1EA]"
                >
                  <option value="">
                    {noActiveEmployees
                      ? "No active employees"
                      : loadingEmployees
                        ? "Loading employees..."
                        : "Select Employee..."}
                  </option>
                  {filteredEmployees.map((emp) => (
                    <option key={emp.id} value={emp.id}>
                      {emp.first_name} {emp.last_name} ({emp.employee_code})
                      {emp.department_name ? ` — ${emp.department_name}` : ""}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="space-y-1.5">
              <label
                htmlFor="leave-type-select"
                className="block text-xs font-medium text-[#0F3D3E]"
              >
                Leave Type <span className="text-red-600">*</span>
              </label>
              <select
                id="leave-type-select"
                required
                value={form.leave_type_id}
                onChange={(e) => setForm({ ...form, leave_type_id: e.target.value })}
                className="w-full px-3 py-2 text-sm rounded border border-[#D5CDBD]"
              >
                {types.length === 0 ? (
                  <option value="">No leave types available</option>
                ) : (
                  types.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))
                )}
              </select>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="leave-start-date"
                className="block text-xs font-medium text-[#0F3D3E]"
              >
                Start Date <span className="text-red-600">*</span>
              </label>
              <input
                id="leave-start-date"
                type="date"
                required
                value={form.start_date}
                onChange={(e) => setForm({ ...form, start_date: e.target.value })}
                className="w-full px-3 py-2 text-sm rounded border border-[#D5CDBD]"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="leave-end-date"
                className="block text-xs font-medium text-[#0F3D3E]"
              >
                End Date <span className="text-red-600">*</span>
              </label>
              <input
                id="leave-end-date"
                type="date"
                required
                min={form.start_date || undefined}
                value={form.end_date}
                onChange={(e) => setForm({ ...form, end_date: e.target.value })}
                className="w-full px-3 py-2 text-sm rounded border border-[#D5CDBD]"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="leave-reason"
              className="block text-xs font-medium text-[#0F3D3E]"
            >
              Reason <span className="text-red-600">*</span>
            </label>
            <textarea
              id="leave-reason"
              required
              rows={2}
              placeholder="Reason for leave..."
              value={form.reason}
              onChange={(e) => setForm({ ...form, reason: e.target.value })}
              className="w-full px-3 py-2 text-sm rounded border border-[#D5CDBD]"
            />
          </div>

          <div>
            <button
              type="submit"
              disabled={submitting || noActiveEmployees || types.length === 0}
              className="px-4 py-2 rounded bg-[#FFD400] text-[#0F3D3E] text-sm font-semibold hover:bg-[#E6BF00] disabled:opacity-60"
            >
              {submitting ? "Submitting..." : "Submit Leave"}
            </button>
          </div>
        </form>
      )}

      <div className="bg-white rounded-lg border border-[#D5CDBD] overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-[#F4F1EA] text-xs uppercase text-[#0F3D3E]">
              <tr>
                <th className="text-left px-5 py-3">Employee</th>
                <th className="text-left px-5 py-3">Leave Type</th>
                <th className="text-left px-5 py-3">Start Date – End Date</th>
                <th className="text-left px-5 py-3">Reason</th>
                <th className="text-left px-5 py-3">Status</th>
                {canApprove && <th className="text-right px-5 py-3">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EAE5DC]">
              {requests.length === 0 ? (
                <tr>
                  <td
                    colSpan={canApprove ? 6 : 5}
                    className="px-5 py-8 text-center text-xs text-[#546A6B]"
                  >
                    No leave requests found.
                  </td>
                </tr>
              ) : (
                requests.map((r) => {
                  const isOwnRequest =
                    Boolean(user?.employee_id) && r.employee_id === user?.employee_id;
                  return (
                    <tr key={r.id} className="hover:bg-[#FAF9F6]">
                      <td className="px-5 py-3">
                        <div className="font-medium text-[#0F3D3E]">{r.employee_name}</div>
                        <div className="text-xs text-[#546A6B]">
                          {r.employee_code}
                          {r.department_name ? ` • ${r.department_name}` : ""}
                        </div>
                      </td>
                      <td className="px-5 py-3 whitespace-nowrap">{r.leave_type_name}</td>
                      <td className="px-5 py-3 whitespace-nowrap font-mono text-xs">
                        {r.start_date} – {r.end_date}
                      </td>
                      <td className="px-5 py-3 text-xs text-[#546A6B] max-w-xs">{r.reason}</td>
                      <td className="px-5 py-3">
                        <StatusBadge status={r.status} />
                      </td>
                      {canApprove && (
                        <td className="px-5 py-3 text-right">
                          {r.status === "pending" && !isOwnRequest && (
                            <div className="inline-flex gap-2">
                              <button
                                type="button"
                                onClick={() => handleReview(r.id, "approved")}
                                className="p-1.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 hover:bg-emerald-100"
                                title="Approve"
                                aria-label={`Approve leave for ${r.employee_name}`}
                              >
                                <Check className="w-4 h-4" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleReview(r.id, "rejected")}
                                className="p-1.5 rounded bg-red-50 text-red-800 border border-red-200 hover:bg-red-100"
                                title="Reject"
                                aria-label={`Reject leave for ${r.employee_name}`}
                              >
                                <X className="w-4 h-4" />
                              </button>
                            </div>
                          )}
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
    </AppShell>
  );
}
