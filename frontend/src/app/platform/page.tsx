"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { Building2, Pencil, Plus, Search, ShieldCheck } from "lucide-react";
import { AppShell } from "@/components/ui/AppShell";
import { StatusBadge } from "@/components/ui/StatusBadge";
import { ApiError, apiFetch } from "@/lib/api";
import { useAuth } from "@/lib/auth-context";
import {
  OrgDetailEditModal,
  PlatformAuditLogItem,
  PlatformAuditLogsPanel,
  PlatformOrgItem,
  PlatformSettingsData,
  PlatformSettingsPanel,
  PlatformUserItem,
  PlatformUsersPanel,
} from "@/components/platform/PlatformAdminPanels";

interface Analytics {
  total_organizations: number;
  active_organizations: number;
  suspended_organizations: number;
  total_active_employees: number;
  total_attendance_sessions_today: number;
}

type PlatformTab = "organizations" | "users" | "settings" | "audit";

export default function PlatformAdminPage() {
  const { user } = useAuth();
  const [tab, setTab] = useState<PlatformTab>("organizations");

  const [analytics, setAnalytics] = useState<Analytics | null>(null);
  const [orgs, setOrgs] = useState<PlatformOrgItem[]>([]);
  const [platformUsers, setPlatformUsers] = useState<PlatformUserItem[]>([]);
  const [platformSettings, setPlatformSettings] = useState<PlatformSettingsData | null>(null);
  const [auditLogs, setAuditLogs] = useState<PlatformAuditLogItem[]>([]);

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [auditActionFilter, setAuditActionFilter] = useState("");

  const [showOnboard, setShowOnboard] = useState(false);
  const [editingOrg, setEditingOrg] = useState<PlatformOrgItem | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const loadSeqRef = useRef(0);

  const [form, setForm] = useState({
    name: "",
    organization_type: "hotel",
    contact_person: "",
    business_email: "",
    phone_number: "",
    country: "Ethiopia",
    timezone: "Africa/Addis_Ababa",
    admin_full_name: "",
    admin_email: "",
    admin_password: "",
  });

  const loadAll = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    try {
      const orgParams = new URLSearchParams();
      if (search.trim()) orgParams.set("search", search.trim());
      if (statusFilter) orgParams.set("status", statusFilter);

      const logParams = new URLSearchParams();
      if (auditActionFilter.trim()) logParams.set("action", auditActionFilter.trim());

      const [a, o, u, ps, logs] = await Promise.all([
        apiFetch<Analytics>("/platform/analytics"),
        apiFetch<PlatformOrgItem[]>(`/platform/organizations?${orgParams.toString()}`),
        apiFetch<PlatformUserItem[]>("/platform/users"),
        apiFetch<PlatformSettingsData>("/platform/settings"),
        apiFetch<PlatformAuditLogItem[]>(`/platform/audit-logs?${logParams.toString()}`),
      ]);
      if (seq !== loadSeqRef.current) return;
      setAnalytics(a);
      setOrgs(o);
      setPlatformUsers(u);
      setPlatformSettings(ps);
      setAuditLogs(logs);
    } catch (err) {
      if (seq === loadSeqRef.current) {
        setError(err instanceof ApiError ? err.message : "Failed to load platform data");
      }
    }
  }, [search, statusFilter, auditActionFilter]);

  useEffect(() => {
    let cancelled = false;
    const seq = ++loadSeqRef.current;
    (async () => {
      try {
        const orgParams = new URLSearchParams();
        if (search.trim()) orgParams.set("search", search.trim());
        if (statusFilter) orgParams.set("status", statusFilter);

        const logParams = new URLSearchParams();
        if (auditActionFilter.trim()) logParams.set("action", auditActionFilter.trim());

        const [a, o, u, ps, logs] = await Promise.all([
          apiFetch<Analytics>("/platform/analytics"),
          apiFetch<PlatformOrgItem[]>(`/platform/organizations?${orgParams.toString()}`),
          apiFetch<PlatformUserItem[]>("/platform/users"),
          apiFetch<PlatformSettingsData>("/platform/settings"),
          apiFetch<PlatformAuditLogItem[]>(`/platform/audit-logs?${logParams.toString()}`),
        ]);
        if (!cancelled && seq === loadSeqRef.current) {
          setAnalytics(a);
          setOrgs(o);
          setPlatformUsers(u);
          setPlatformSettings(ps);
          setAuditLogs(logs);
        }
      } catch (err) {
        if (!cancelled && seq === loadSeqRef.current) {
          setError(err instanceof ApiError ? err.message : "Failed to load platform data");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [search, statusFilter, auditActionFilter]);

  const handleOnboard = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await apiFetch("/platform/organizations", {
        method: "POST",
        body: JSON.stringify(form),
      });
      setShowOnboard(false);
      setNotice(`Organization '${form.name}' onboarded.`);
      setForm({
        name: "",
        organization_type: "hotel",
        contact_person: "",
        business_email: "",
        phone_number: "",
        country: "Ethiopia",
        timezone: "Africa/Addis_Ababa",
        admin_full_name: "",
        admin_email: "",
        admin_password: "",
      });
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Onboarding failed");
    }
  };

  const handleSetOrgStatus = async (
    org: PlatformOrgItem,
    nextStatus: "active" | "suspended" | "inactive"
  ) => {
    setError(null);
    setNotice(null);
    try {
      await apiFetch(`/platform/organizations/${org.id}/status`, {
        method: "PATCH",
        body: JSON.stringify({ status: nextStatus }),
      });
      setNotice(`Organization '${org.name}' marked as ${nextStatus}.`);
      await loadAll();
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : "Failed to update organization status"
      );
    }
  };

  const handleSavePlatformSettings = async (next: Partial<PlatformSettingsData>) => {
    setError(null);
    setNotice(null);
    try {
      const updated = await apiFetch<PlatformSettingsData>("/platform/settings", {
        method: "PATCH",
        body: JSON.stringify(next),
      });
      setPlatformSettings(updated);
      setNotice("Platform settings updated.");
      await loadAll();
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : "Failed to save platform settings"
      );
    }
  };

  return (
    <AppShell
      title="Platform Owner Console"
      subtitle="Manage organizations, platform administrators, settings, and audit logs"
    >
      {error && (
        <div className="mb-4 p-3 rounded bg-red-50 border border-red-200 text-xs text-red-800">
          {error}
        </div>
      )}
      {notice && (
        <div className="mb-4 p-3 rounded bg-emerald-50 border border-emerald-200 text-xs text-emerald-900">
          {notice}
        </div>
      )}

      {/* Platform KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
        <div className="bg-[#0F3D3E] text-white rounded-lg p-4">
          <div className="text-xs text-[#D7E4E4]">Total Organizations</div>
          <div className="text-2xl font-bold mt-1">{analytics?.total_organizations ?? 0}</div>
        </div>
        <div className="bg-white border border-[#D5CDBD] rounded-lg p-4">
          <div className="text-xs text-[#546A6B]">Active Organizations</div>
          <div className="text-2xl font-bold text-[#0F3D3E] mt-1">
            {analytics?.active_organizations ?? 0}
          </div>
        </div>
        <div className="bg-white border border-[#D5CDBD] rounded-lg p-4">
          <div className="text-xs text-[#546A6B]">Total Active Employees</div>
          <div className="text-2xl font-bold text-[#0F3D3E] mt-1">
            {analytics?.total_active_employees ?? 0}
          </div>
        </div>
        <div className="bg-white border border-[#D5CDBD] rounded-lg p-4">
          <div className="text-xs text-[#546A6B]">Sessions Today</div>
          <div className="text-2xl font-bold text-[#0F3D3E] mt-1">
            {analytics?.total_attendance_sessions_today ?? 0}
          </div>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap gap-2 mb-6 border-b border-[#D5CDBD] pb-3">
        {(
          [
            ["organizations", "Organizations"],
            ["users", "Platform Users"],
            ["settings", "Platform Settings"],
            ["audit", "Audit Logs"],
          ] as [PlatformTab, string][]
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            className={`px-4 py-2 rounded-md text-xs font-semibold transition-colors ${
              tab === key
                ? "bg-[#0F3D3E] text-[#FFD400]"
                : "bg-white border border-[#D5CDBD] text-[#0F3D3E] hover:bg-[#F4F1EA]"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === "organizations" && (
        <>
          <div className="flex flex-wrap justify-between items-center gap-3 mb-4">
            <div className="flex flex-wrap items-center gap-3 flex-1">
              <h2 className="text-sm font-semibold text-[#0F3D3E] flex items-center gap-2">
                <Building2 className="w-4 h-4" /> Registered Organizations
              </h2>
              <div className="relative min-w-[220px] flex-1 max-w-xs">
                <Search className="w-4 h-4 text-[#546A6B] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search name, slug, email..."
                  className="w-full pl-9 pr-3 py-1.5 text-sm rounded border border-[#D5CDBD] bg-white"
                />
              </div>
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="px-3 py-1.5 text-sm rounded border border-[#D5CDBD] bg-white"
              >
                <option value="">All Statuses</option>
                <option value="active">Active</option>
                <option value="suspended">Suspended</option>
                <option value="inactive">Inactive</option>
              </select>
            </div>

            <button
              type="button"
              onClick={() => setShowOnboard(!showOnboard)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#FFD400] text-[#0F3D3E] text-sm font-semibold hover:bg-[#E6BF00]"
            >
              <Plus className="w-4 h-4" /> Onboard Organization
            </button>
          </div>

          {showOnboard && (
            <form
              onSubmit={handleOnboard}
              className="bg-white rounded-lg border border-[#D5CDBD] p-6 mb-6 space-y-4"
            >
              <h3 className="text-sm font-semibold text-[#0F3D3E] flex items-center gap-2">
                <ShieldCheck className="w-4 h-4" /> New Organization Onboarding
              </h3>
              <div className="grid sm:grid-cols-3 gap-3">
                <input
                  required
                  placeholder="Organization Name"
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  className="px-3 py-2 text-sm rounded border border-[#D5CDBD]"
                />
                <select
                  value={form.organization_type}
                  onChange={(e) => setForm({ ...form, organization_type: e.target.value })}
                  className="px-3 py-2 text-sm rounded border border-[#D5CDBD]"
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
                </select>
                <input
                  required
                  placeholder="Time Zone (e.g. Africa/Addis_Ababa)"
                  value={form.timezone}
                  onChange={(e) => setForm({ ...form, timezone: e.target.value })}
                  className="px-3 py-2 text-sm rounded border border-[#D5CDBD]"
                />
                <input
                  required
                  placeholder="Contact Person"
                  value={form.contact_person}
                  onChange={(e) => setForm({ ...form, contact_person: e.target.value })}
                  className="px-3 py-2 text-sm rounded border border-[#D5CDBD]"
                />
                <input
                  required
                  type="email"
                  placeholder="Business Email"
                  value={form.business_email}
                  onChange={(e) => setForm({ ...form, business_email: e.target.value })}
                  className="px-3 py-2 text-sm rounded border border-[#D5CDBD]"
                />
                <input
                  required
                  placeholder="Phone Number"
                  value={form.phone_number}
                  onChange={(e) => setForm({ ...form, phone_number: e.target.value })}
                  className="px-3 py-2 text-sm rounded border border-[#D5CDBD]"
                />
                <input
                  required
                  placeholder="Initial Admin Full Name"
                  value={form.admin_full_name}
                  onChange={(e) => setForm({ ...form, admin_full_name: e.target.value })}
                  className="px-3 py-2 text-sm rounded border border-[#D5CDBD]"
                />
                <input
                  required
                  type="email"
                  placeholder="Initial Admin Email"
                  value={form.admin_email}
                  onChange={(e) => setForm({ ...form, admin_email: e.target.value })}
                  className="px-3 py-2 text-sm rounded border border-[#D5CDBD]"
                />
                <input
                  required
                  type="password"
                  minLength={8}
                  placeholder="Initial Admin Password"
                  value={form.admin_password}
                  onChange={(e) => setForm({ ...form, admin_password: e.target.value })}
                  className="px-3 py-2 text-sm rounded border border-[#D5CDBD]"
                />
              </div>
              <button
                type="submit"
                className="px-5 py-2 rounded bg-[#0F3D3E] text-white text-sm font-semibold"
              >
                Create Organization & Admin
              </button>
            </form>
          )}

          <div className="bg-white rounded-lg border border-[#D5CDBD] overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-[#F4F1EA] text-xs uppercase text-[#0F3D3E]">
                <tr>
                  <th className="text-left px-5 py-3">Organization</th>
                  <th className="text-left px-5 py-3">Slug</th>
                  <th className="text-left px-5 py-3">Type</th>
                  <th className="text-left px-5 py-3">Time Zone</th>
                  <th className="text-left px-5 py-3">Employees</th>
                  <th className="text-left px-5 py-3">Status</th>
                  <th className="text-right px-5 py-3">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EAE5DC]">
                {orgs.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-5 py-6 text-center text-xs text-[#546A6B]">
                      No matching organizations found.
                    </td>
                  </tr>
                ) : (
                  orgs.map((o) => (
                    <tr key={o.id}>
                      <td className="px-5 py-3">
                        <div className="font-medium text-[#0F3D3E]">{o.name}</div>
                        <div className="text-xs text-[#546A6B]">{o.business_email}</div>
                      </td>
                      <td className="px-5 py-3 font-mono text-xs text-[#546A6B]">{o.slug}</td>
                      <td className="px-5 py-3 capitalize">{o.organization_type}</td>
                      <td className="px-5 py-3 text-xs text-[#546A6B]">{o.timezone}</td>
                      <td className="px-5 py-3">{o.active_employees_count}</td>
                      <td className="px-5 py-3">
                        <StatusBadge status={o.status} />
                      </td>
                      <td className="px-5 py-3 text-right">
                        <div className="inline-flex flex-wrap justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setEditingOrg(o)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#C9C0B1] text-xs font-medium hover:bg-[#F4F1EA]"
                          >
                            <Pencil className="w-3 h-3" /> Edit
                          </button>
                          {o.status !== "active" && (
                            <button
                              type="button"
                              onClick={() => handleSetOrgStatus(o, "active")}
                              className="px-3 py-1 rounded border border-[#C9C0B1] text-xs font-medium hover:bg-[#F4F1EA]"
                            >
                              Activate
                            </button>
                          )}
                          {o.status === "active" && (
                            <button
                              type="button"
                              onClick={() => handleSetOrgStatus(o, "suspended")}
                              className="px-3 py-1 rounded border border-[#C9C0B1] text-xs font-medium hover:bg-[#F4F1EA]"
                            >
                              Suspend
                            </button>
                          )}
                          {o.status !== "inactive" && (
                            <button
                              type="button"
                              onClick={() => handleSetOrgStatus(o, "inactive")}
                              className="px-3 py-1 rounded border border-[#C9C0B1] text-xs font-medium hover:bg-[#F4F1EA]"
                            >
                              Deactivate
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      {tab === "users" && (
        <PlatformUsersPanel
          currentUserId={user?.id || ""}
          users={platformUsers}
          onReload={loadAll}
          onError={(msg) => {
            setNotice(null);
            setError(msg);
          }}
          onNotice={(msg) => {
            setError(null);
            setNotice(msg);
          }}
        />
      )}

      {tab === "settings" && platformSettings && (
        <PlatformSettingsPanel
          key={platformSettings.id + platformSettings.platform_name}
          settings={platformSettings}
          onSave={handleSavePlatformSettings}
        />
      )}

      {tab === "audit" && (
        <PlatformAuditLogsPanel
          logs={auditLogs}
          actionFilter={auditActionFilter}
          onActionFilterChange={setAuditActionFilter}
        />
      )}

      {editingOrg && (
        <OrgDetailEditModal
          org={editingOrg}
          onClose={() => setEditingOrg(null)}
          onSaved={loadAll}
          onError={(msg) => {
            setNotice(null);
            setError(msg);
          }}
          onNotice={(msg) => {
            setError(null);
            setNotice(msg);
          }}
        />
      )}
    </AppShell>
  );
}
