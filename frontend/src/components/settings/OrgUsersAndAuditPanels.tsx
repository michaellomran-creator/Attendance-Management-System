"use client";

import React, { useState } from "react";
import { History, Plus, Shield, UserCheck, UserX } from "lucide-react";
import { StatusBadge } from "@/components/ui/StatusBadge";
import { ApiError, apiFetch } from "@/lib/api";
import { formatDateTimeInTimezone } from "@/lib/timezone";
import type { DepartmentItem } from "@/components/settings/OrgStructurePanels";

export interface OrgUserItem {
  id: string;
  email: string;
  full_name: string;
  is_active: boolean;
  roles: string[];
  assigned_department_ids: string[];
  last_login_at: string | null;
}

export interface AuditLogItem {
  id: string;
  actor_email: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  reason: string | null;
  created_at: string;
}

interface OrgUsersPanelProps {
  currentUserId: string;
  users: OrgUserItem[];
  departments: DepartmentItem[];
  onReload: () => Promise<void>;
  onError: (msg: string) => void;
  onNotice: (msg: string) => void;
}

export function OrgUsersPanel({
  currentUserId,
  users,
  departments,
  onReload,
  onError,
  onNotice,
}: OrgUsersPanelProps) {
  const [form, setForm] = useState({
    full_name: "",
    email: "",
    password: "",
    role_code: "hr_manager",
    assigned_department_ids: [] as string[],
  });
  const [creating, setCreating] = useState(false);

  const toggleDept = (deptId: string) => {
    setForm((prev) => ({
      ...prev,
      assigned_department_ids: prev.assigned_department_ids.includes(deptId)
        ? prev.assigned_department_ids.filter((id) => id !== deptId)
        : [...prev.assigned_department_ids, deptId],
    }));
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreating(true);
    try {
      await apiFetch("/organizations/users", {
        method: "POST",
        body: JSON.stringify({
          full_name: form.full_name,
          email: form.email,
          password: form.password,
          role_code: form.role_code,
          assigned_department_ids:
            form.role_code === "department_manager" ? form.assigned_department_ids : [],
        }),
      });
      setForm({
        full_name: "",
        email: "",
        password: "",
        role_code: "hr_manager",
        assigned_department_ids: [],
      });
      onNotice("Organization user created.");
      await onReload();
    } catch (err) {
      onError(err instanceof ApiError ? err.message : "Failed to create user");
    } finally {
      setCreating(false);
    }
  };

  const handleChangeRole = async (user: OrgUserItem, nextRole: string) => {
    try {
      await apiFetch(`/organizations/users/${user.id}`, {
        method: "PATCH",
        body: JSON.stringify({ role_code: nextRole }),
      });
      onNotice(`Updated role for ${user.email}.`);
      await onReload();
    } catch (err) {
      onError(err instanceof ApiError ? err.message : "Failed to update role");
    }
  };

  const handleToggleActive = async (user: OrgUserItem) => {
    try {
      await apiFetch(`/organizations/users/${user.id}`, {
        method: "PATCH",
        body: JSON.stringify({ is_active: !user.is_active }),
      });
      onNotice(`${user.email} ${user.is_active ? "deactivated" : "activated"}.`);
      await onReload();
    } catch (err) {
      onError(err instanceof ApiError ? err.message : "Failed to update user status");
    }
  };

  return (
    <div className="space-y-6">
      <form
        onSubmit={handleCreateUser}
        className="bg-white rounded-lg border border-[#D5CDBD] p-5 space-y-4"
      >
        <h2 className="text-sm font-semibold text-[#0F3D3E] flex items-center gap-2">
          <Shield className="w-4 h-4" /> Create Organization User
        </h2>
        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <input
            required
            placeholder="Full Name *"
            value={form.full_name}
            onChange={(e) => setForm({ ...form, full_name: e.target.value })}
            className="px-3 py-2 text-sm rounded border border-[#D5CDBD]"
          />
          <input
            required
            type="email"
            placeholder="Email Address *"
            value={form.email}
            onChange={(e) => setForm({ ...form, email: e.target.value })}
            className="px-3 py-2 text-sm rounded border border-[#D5CDBD]"
          />
          <input
            required
            type="password"
            minLength={8}
            placeholder="Password (min 8) *"
            value={form.password}
            onChange={(e) => setForm({ ...form, password: e.target.value })}
            className="px-3 py-2 text-sm rounded border border-[#D5CDBD]"
          />
          <select
            value={form.role_code}
            onChange={(e) => setForm({ ...form, role_code: e.target.value })}
            className="px-3 py-2 text-sm rounded border border-[#D5CDBD]"
          >
            <option value="org_admin">Organization Admin</option>
            <option value="hr_manager">HR Manager (Optional)</option>
            <option value="department_manager">Supervisor / Dept Manager (Optional)</option>
            <option value="employee">Employee Login</option>
          </select>
        </div>

        {form.role_code === "department_manager" && departments.length > 0 && (
          <div className="p-3 rounded bg-[#F4F1EA] border border-[#D5CDBD]">
            <div className="text-xs font-medium text-[#0F3D3E] mb-2">
              Assigned Departments
            </div>
            <div className="flex flex-wrap gap-3 text-xs">
              {departments.map((d) => (
                <label key={d.id} className="inline-flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={form.assigned_department_ids.includes(d.id)}
                    onChange={() => toggleDept(d.id)}
                  />
                  {d.name}
                </label>
              ))}
            </div>
          </div>
        )}

        <button
          type="submit"
          disabled={creating}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded bg-[#FFD400] text-[#0F3D3E] text-sm font-semibold hover:bg-[#E6BF00] disabled:opacity-60"
        >
          <Plus className="w-4 h-4" />
          {creating ? "Creating..." : "Create User"}
        </button>
      </form>

      <div className="bg-white rounded-lg border border-[#D5CDBD] overflow-hidden">
        <div className="px-5 py-3 border-b border-[#D5CDBD] font-semibold text-sm text-[#0F3D3E]">
          Organization Users & Roles
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-[#F4F1EA] text-xs uppercase text-[#0F3D3E]">
              <tr>
                <th className="text-left px-4 py-2.5">User</th>
                <th className="text-left px-4 py-2.5">Role</th>
                <th className="text-left px-4 py-2.5">Status</th>
                <th className="text-right px-4 py-2.5">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EAE5DC]">
              {users.map((u) => (
                <tr key={u.id}>
                  <td className="px-4 py-3">
                    <div className="font-medium text-[#0F3D3E]">{u.full_name}</div>
                    <div className="text-xs text-[#546A6B]">{u.email}</div>
                  </td>
                  <td className="px-4 py-3">
                    <select
                      value={u.roles[0] || "employee"}
                      disabled={u.id === currentUserId}
                      onChange={(e) => handleChangeRole(u, e.target.value)}
                      className="px-2.5 py-1 text-xs rounded border border-[#D5CDBD] bg-[#FAF9F6] disabled:opacity-60"
                    >
                      <option value="org_admin">org_admin</option>
                      <option value="hr_manager">hr_manager</option>
                      <option value="department_manager">department_manager</option>
                      <option value="employee">employee</option>
                    </select>
                  </td>
                  <td className="px-4 py-3">
                    <StatusBadge status={u.is_active ? "active" : "inactive"} />
                  </td>
                  <td className="px-4 py-3 text-right">
                    <button
                      type="button"
                      disabled={u.id === currentUserId}
                      onClick={() => handleToggleActive(u)}
                      className="inline-flex items-center gap-1 px-3 py-1 rounded border border-[#C9C0B1] text-xs font-medium hover:bg-[#F4F1EA] disabled:opacity-40"
                    >
                      {u.is_active ? (
                        <>
                          <UserX className="w-3.5 h-3.5" /> Deactivate
                        </>
                      ) : (
                        <>
                          <UserCheck className="w-3.5 h-3.5" /> Activate
                        </>
                      )}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

export function OrgAuditLogsPanel({
  logs,
  organizationTimezone,
}: {
  logs: AuditLogItem[];
  organizationTimezone?: string | null;
}) {
  return (
    <div className="bg-white rounded-lg border border-[#D5CDBD] overflow-hidden">
      <div className="px-5 py-3 border-b border-[#D5CDBD] font-semibold text-sm text-[#0F3D3E] flex items-center gap-2">
        <History className="w-4 h-4" /> Organization Audit Logs
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-[#F4F1EA] text-xs uppercase text-[#0F3D3E]">
            <tr>
              <th className="text-left px-4 py-2.5">Timestamp</th>
              <th className="text-left px-4 py-2.5">Actor</th>
              <th className="text-left px-4 py-2.5">Action</th>
              <th className="text-left px-4 py-2.5">Entity</th>
              <th className="text-left px-4 py-2.5">Reason</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#EAE5DC]">
            {logs.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-4 py-6 text-center text-xs text-[#546A6B]">
                  No audit events recorded yet.
                </td>
              </tr>
            ) : (
              logs.map((log) => (
                <tr key={log.id}>
                  <td className="px-4 py-2.5 text-xs text-[#546A6B] whitespace-nowrap">
                    {formatDateTimeInTimezone(log.created_at, organizationTimezone)}
                  </td>
                  <td className="px-4 py-2.5 text-xs font-medium text-[#0F3D3E]">
                    {log.actor_email || "System"}
                  </td>
                  <td className="px-4 py-2.5 font-mono text-xs">{log.action}</td>
                  <td className="px-4 py-2.5 text-xs text-[#546A6B]">
                    {log.entity_type}
                  </td>
                  <td className="px-4 py-2.5 text-xs text-[#546A6B]">
                    {log.reason || "—"}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
