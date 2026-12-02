"use client";

import React, { useState } from "react";
import {
  Copy,
  History,
  Plus,
  Settings,
  ShieldCheck,
  UserCheck,
  UserX,
  X,
} from "lucide-react";
import { StatusBadge } from "@/components/ui/StatusBadge";
import { ApiError, apiFetch } from "@/lib/api";
import { formatDateTimeInTimezone } from "@/lib/timezone";

export interface PlatformOrgItem {
  id: string;
  name: string;
  slug: string;
  organization_type: string;
  contact_person: string;
  business_email: string;
  phone_number: string;
  country: string;
  timezone: string;
  address: string | null;
  estimated_employees: number | null;
  status: string;
  active_employees_count: number;
}

export interface PlatformUserItem {
  id: string;
  email: string;
  full_name: string;
  is_active: boolean;
  is_platform_admin: boolean;
  last_login_at: string | null;
  created_at: string;
}

export interface PlatformSettingsData {
  id: string;
  platform_name: string;
  support_email: string | null;
  default_timezone: string;
  allow_self_registration: boolean;
  maintenance_mode: boolean;
}

export interface PlatformAuditLogItem {
  id: string;
  organization_id: string | null;
  organization_timezone?: string | null;
  actor_email: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  reason: string | null;
  ip_address: string | null;
  created_at: string;
}

export function OrgDetailEditModal({
  org,
  onClose,
  onSaved,
  onError,
  onNotice,
}: {
  org: PlatformOrgItem;
  onClose: () => void;
  onSaved: () => Promise<void>;
  onError: (msg: string) => void;
  onNotice: (msg: string) => void;
}) {
  const [form, setForm] = useState({
    name: org.name,
    organization_type: org.organization_type,
    contact_person: org.contact_person,
    business_email: org.business_email,
    phone_number: org.phone_number,
    country: org.country,
    timezone: org.timezone,
    address: org.address || "",
    estimated_employees: org.estimated_employees ? String(org.estimated_employees) : "",
  });
  const [saving, setSaving] = useState(false);

  const portalUrl =
    typeof window !== "undefined"
      ? `${window.location.origin}/?org=${org.slug}`
      : `/?org=${org.slug}`;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiFetch(`/platform/organizations/${org.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          name: form.name,
          organization_type: form.organization_type,
          contact_person: form.contact_person,
          business_email: form.business_email,
          phone_number: form.phone_number,
          country: form.country,
          timezone: form.timezone,
          address: form.address || null,
          estimated_employees: form.estimated_employees
            ? Number(form.estimated_employees)
            : null,
        }),
      });
      onNotice(`Updated '${form.name}'.`);
      onClose();
      await onSaved();
    } catch (err) {
      onError(err instanceof ApiError ? err.message : "Failed to update organization");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
      <div className="bg-white rounded-lg border border-[#D5CDBD] max-w-2xl w-full p-6 max-h-[90vh] overflow-y-auto space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-[#0F3D3E]">
              Organization Details & Edit
            </h2>
            <p className="text-xs text-[#546A6B]">
              Slug: <code className="font-mono">{org.slug}</code> • Active Employees:{" "}
              <strong>{org.active_employees_count}</strong>
            </p>
          </div>
          <button type="button" onClick={onClose}>
            <X className="w-5 h-5 text-[#546A6B]" />
          </button>
        </div>

        <div className="p-3 rounded bg-[#F4F1EA] border border-[#D5CDBD] flex items-center justify-between gap-2 text-xs">
          <div className="min-w-0">
            <div className="font-semibold text-[#0F3D3E]">Attendance Portal Link</div>
            <div className="font-mono text-[#546A6B] truncate">{portalUrl}</div>
          </div>
          <button
            type="button"
            onClick={() => {
              navigator.clipboard.writeText(portalUrl);
              onNotice("Portal URL copied.");
            }}
            className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-[#0F3D3E] text-white font-semibold"
          >
            <Copy className="w-3.5 h-3.5" /> Copy
          </button>
        </div>

        <form onSubmit={handleSave} className="space-y-3">
          <div className="grid sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-[#546A6B] mb-1">Organization Name</label>
              <input
                required
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                className="w-full px-3 py-2 text-sm rounded border border-[#D5CDBD]"
              />
            </div>
            <div>
              <label className="block text-xs text-[#546A6B] mb-1">Organization Type</label>
              <select
                value={form.organization_type}
                onChange={(e) => setForm({ ...form, organization_type: e.target.value })}
                className="w-full px-3 py-2 text-sm rounded border border-[#D5CDBD]"
              >
                <option value="hotel">Hotel / Hospitality</option>
                <option value="hospital">Hospital / Clinic</option>
                <option value="factory">Factory / Manufacturing</option>
                <option value="restaurant">Restaurant / Cafe</option>
                <option value="school">School / University</option>
                <option value="office">Office / Corporate</option>
                <option value="retail">Retail</option>
                <option value="construction">Construction</option>
                <option value="ngo">NGO / Institution</option>
                <option value="other">Other</option>
              </select>
            </div>
            <div>
              <label className="block text-xs text-[#546A6B] mb-1">Contact Person</label>
              <input
                required
                value={form.contact_person}
                onChange={(e) => setForm({ ...form, contact_person: e.target.value })}
                className="w-full px-3 py-2 text-sm rounded border border-[#D5CDBD]"
              />
            </div>
            <div>
              <label className="block text-xs text-[#546A6B] mb-1">Business Email</label>
              <input
                required
                type="email"
                value={form.business_email}
                onChange={(e) => setForm({ ...form, business_email: e.target.value })}
                className="w-full px-3 py-2 text-sm rounded border border-[#D5CDBD]"
              />
            </div>
            <div>
              <label className="block text-xs text-[#546A6B] mb-1">Phone Number</label>
              <input
                required
                value={form.phone_number}
                onChange={(e) => setForm({ ...form, phone_number: e.target.value })}
                className="w-full px-3 py-2 text-sm rounded border border-[#D5CDBD]"
              />
            </div>
            <div>
              <label className="block text-xs text-[#546A6B] mb-1">IANA Timezone</label>
              <input
                required
                value={form.timezone}
                onChange={(e) => setForm({ ...form, timezone: e.target.value })}
                className="w-full px-3 py-2 text-sm rounded border border-[#D5CDBD]"
              />
            </div>
            <div>
              <label className="block text-xs text-[#546A6B] mb-1">Country</label>
              <input
                required
                value={form.country}
                onChange={(e) => setForm({ ...form, country: e.target.value })}
                className="w-full px-3 py-2 text-sm rounded border border-[#D5CDBD]"
              />
            </div>
            <div>
              <label className="block text-xs text-[#546A6B] mb-1">
                Estimated Employees
              </label>
              <input
                type="number"
                min={1}
                value={form.estimated_employees}
                onChange={(e) =>
                  setForm({ ...form, estimated_employees: e.target.value })
                }
                className="w-full px-3 py-2 text-sm rounded border border-[#D5CDBD]"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs text-[#546A6B] mb-1">Address</label>
            <input
              value={form.address}
              onChange={(e) => setForm({ ...form, address: e.target.value })}
              className="w-full px-3 py-2 text-sm rounded border border-[#D5CDBD]"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded border border-[#D5CDBD] text-sm"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 rounded bg-[#FFD400] text-[#0F3D3E] text-sm font-semibold hover:bg-[#E6BF00] disabled:opacity-60"
            >
              {saving ? "Saving..." : "Save Changes"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export function PlatformUsersPanel({
  currentUserId,
  users,
  onReload,
  onError,
  onNotice,
}: {
  currentUserId: string;
  users: PlatformUserItem[];
  onReload: () => Promise<void>;
  onError: (msg: string) => void;
  onNotice: (msg: string) => void;
}) {
  const [form, setForm] = useState({ full_name: "", email: "", password: "" });
  const [creating, setCreating] = useState(false);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreating(true);
    try {
      await apiFetch("/platform/users", {
        method: "POST",
        body: JSON.stringify(form),
      });
      setForm({ full_name: "", email: "", password: "" });
      onNotice("Platform administrator created.");
      await onReload();
    } catch (err) {
      onError(err instanceof ApiError ? err.message : "Failed to create platform user");
    } finally {
      setCreating(false);
    }
  };

  const handleToggle = async (user: PlatformUserItem) => {
    try {
      await apiFetch(`/platform/users/${user.id}`, {
        method: "PATCH",
        body: JSON.stringify({ is_active: !user.is_active }),
      });
      onNotice(`${user.email} ${user.is_active ? "deactivated" : "activated"}.`);
      await onReload();
    } catch (err) {
      onError(err instanceof ApiError ? err.message : "Failed to update platform user");
    }
  };

  return (
    <div className="space-y-6">
      <form
        onSubmit={handleCreate}
        className="bg-white rounded-lg border border-[#D5CDBD] p-5 space-y-4"
      >
        <h2 className="text-sm font-semibold text-[#0F3D3E] flex items-center gap-2">
          <ShieldCheck className="w-4 h-4" /> Add Platform Administrator
        </h2>
        <div className="grid sm:grid-cols-3 gap-3">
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
        </div>
        <button
          type="submit"
          disabled={creating}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded bg-[#FFD400] text-[#0F3D3E] text-sm font-semibold hover:bg-[#E6BF00] disabled:opacity-60"
        >
          <Plus className="w-4 h-4" />
          {creating ? "Adding..." : "Create Platform Admin"}
        </button>
      </form>

      <div className="bg-white rounded-lg border border-[#D5CDBD] overflow-hidden">
        <div className="px-5 py-3 border-b border-[#D5CDBD] font-semibold text-sm text-[#0F3D3E]">
          Platform Administrators
        </div>
        <table className="w-full text-sm">
          <thead className="bg-[#F4F1EA] text-xs uppercase text-[#0F3D3E]">
            <tr>
              <th className="text-left px-4 py-2.5">Name</th>
              <th className="text-left px-4 py-2.5">Email</th>
              <th className="text-left px-4 py-2.5">Status</th>
              <th className="text-right px-4 py-2.5">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#EAE5DC]">
            {users.map((u) => (
              <tr key={u.id}>
                <td className="px-4 py-3 font-medium text-[#0F3D3E]">{u.full_name}</td>
                <td className="px-4 py-3 text-xs text-[#546A6B]">{u.email}</td>
                <td className="px-4 py-3">
                  <StatusBadge status={u.is_active ? "active" : "inactive"} />
                </td>
                <td className="px-4 py-3 text-right">
                  <button
                    type="button"
                    disabled={u.id === currentUserId}
                    onClick={() => handleToggle(u)}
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
  );
}

export function PlatformSettingsPanel({
  settings,
  onSave,
}: {
  settings: PlatformSettingsData;
  onSave: (next: Partial<PlatformSettingsData>) => Promise<void>;
}) {
  const [form, setForm] = useState({
    platform_name: settings.platform_name,
    support_email: settings.support_email || "",
    default_timezone: settings.default_timezone,
    maintenance_mode: settings.maintenance_mode,
  });
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await onSave({
        platform_name: form.platform_name,
        support_email: form.support_email || null,
        default_timezone: form.default_timezone,
        maintenance_mode: form.maintenance_mode,
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="bg-white rounded-lg border border-[#D5CDBD] p-5 space-y-4 max-w-2xl"
    >
      <h2 className="text-sm font-semibold text-[#0F3D3E] flex items-center gap-2">
        <Settings className="w-4 h-4" /> Platform Settings
      </h2>
      <div className="grid sm:grid-cols-2 gap-4">
        <div>
          <label className="block text-xs text-[#546A6B] mb-1">Platform Name</label>
          <input
            required
            value={form.platform_name}
            onChange={(e) => setForm({ ...form, platform_name: e.target.value })}
            className="w-full px-3 py-2 text-sm rounded border border-[#D5CDBD]"
          />
        </div>
        <div>
          <label className="block text-xs text-[#546A6B] mb-1">Support Email</label>
          <input
            type="email"
            value={form.support_email}
            onChange={(e) => setForm({ ...form, support_email: e.target.value })}
            className="w-full px-3 py-2 text-sm rounded border border-[#D5CDBD]"
          />
        </div>
        <div>
          <label className="block text-xs text-[#546A6B] mb-1">Default Timezone</label>
          <input
            required
            value={form.default_timezone}
            onChange={(e) => setForm({ ...form, default_timezone: e.target.value })}
            className="w-full px-3 py-2 text-sm rounded border border-[#D5CDBD]"
          />
        </div>
        <div className="flex items-end pb-2">
          <label className="inline-flex items-center gap-2 text-xs font-medium text-[#0F3D3E]">
            <input
              type="checkbox"
              checked={form.maintenance_mode}
              onChange={(e) => setForm({ ...form, maintenance_mode: e.target.checked })}
            />
            Maintenance Mode Enabled
          </label>
        </div>
      </div>
      <button
        type="submit"
        disabled={saving}
        className="px-4 py-2 rounded bg-[#FFD400] text-[#0F3D3E] text-sm font-semibold hover:bg-[#E6BF00] disabled:opacity-60"
      >
        {saving ? "Saving..." : "Save Platform Settings"}
      </button>
    </form>
  );
}

export function PlatformAuditLogsPanel({
  logs,
  actionFilter,
  onActionFilterChange,
  orgTimezonesById = {},
  defaultTimezone,
}: {
  logs: PlatformAuditLogItem[];
  actionFilter: string;
  onActionFilterChange: (value: string) => void;
  orgTimezonesById?: Record<string, string>;
  defaultTimezone?: string | null;
}) {
  return (
    <div className="bg-white rounded-lg border border-[#D5CDBD] overflow-hidden">
      <div className="px-5 py-3 border-b border-[#D5CDBD] flex flex-wrap items-center justify-between gap-3">
        <span className="font-semibold text-sm text-[#0F3D3E] flex items-center gap-2">
          <History className="w-4 h-4" /> Platform Audit Logs
        </span>
        <input
          type="text"
          value={actionFilter}
          onChange={(e) => onActionFilterChange(e.target.value)}
          placeholder="Filter by action..."
          className="px-3 py-1.5 text-xs rounded border border-[#D5CDBD] bg-[#FAF9F6]"
        />
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-[#F4F1EA] text-xs uppercase text-[#0F3D3E]">
            <tr>
              <th className="text-left px-4 py-2.5">Timestamp</th>
              <th className="text-left px-4 py-2.5">Actor</th>
              <th className="text-left px-4 py-2.5">Action</th>
              <th className="text-left px-4 py-2.5">Entity</th>
              <th className="text-left px-4 py-2.5">IP</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#EAE5DC]">
            {logs.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-4 py-6 text-center text-xs text-[#546A6B]">
                  No platform audit logs found.
                </td>
              </tr>
            ) : (
              logs.map((log) => {
                const rowTz =
                  log.organization_timezone ??
                  (log.organization_id
                    ? orgTimezonesById[log.organization_id]
                    : undefined) ??
                  defaultTimezone;
                return (
                <tr key={log.id}>
                  <td className="px-4 py-2.5 text-xs text-[#546A6B] whitespace-nowrap">
                    {formatDateTimeInTimezone(log.created_at, rowTz)}
                  </td>
                  <td className="px-4 py-2.5 text-xs font-medium text-[#0F3D3E]">
                    {log.actor_email || "System"}
                  </td>
                  <td className="px-4 py-2.5 font-mono text-xs">{log.action}</td>
                  <td className="px-4 py-2.5 text-xs text-[#546A6B]">{log.entity_type}</td>
                  <td className="px-4 py-2.5 font-mono text-xs text-[#546A6B]">
                    {log.ip_address || "—"}
                  </td>
                </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
