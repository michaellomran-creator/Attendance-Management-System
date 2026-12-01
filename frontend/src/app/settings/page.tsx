"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { Building2, Copy, Globe } from "lucide-react";
import { AppShell } from "@/components/ui/AppShell";
import { ApiError, apiFetch } from "@/lib/api";
import { useAuth } from "@/lib/auth-context";
import {
  DepartmentItem,
  LocationItem,
  OrgStructurePanels,
  PositionItem,
  TerminalItem,
} from "@/components/settings/OrgStructurePanels";
import {
  AuditLogItem,
  OrgAuditLogsPanel,
  OrgUserItem,
  OrgUsersPanel,
} from "@/components/settings/OrgUsersAndAuditPanels";

interface OrgProfile {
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
  status: string;
}

interface OrgSettings {
  default_grace_period_minutes: number;
  default_expected_work_minutes: number;
  break_tracking_enabled: boolean;
  overtime_enabled: boolean;
  overtime_requires_approval: boolean;
  terminal_reset_delay_seconds: number;
}

type SettingsTab = "profile" | "structure" | "users" | "audit";

export default function OrganizationSettingsPage() {
  const { user, hasPermission } = useAuth();
  const canManageUsers = hasPermission("org:manage_users");
  const canViewAudit =
    hasPermission("org:view_audit") || hasPermission("org:manage_settings");

  const [tab, setTab] = useState<SettingsTab>("profile");
  const [profile, setProfile] = useState<OrgProfile | null>(null);
  const [settings, setSettings] = useState<OrgSettings | null>(null);
  const [departments, setDepartments] = useState<DepartmentItem[]>([]);
  const [locations, setLocations] = useState<LocationItem[]>([]);
  const [positions, setPositions] = useState<PositionItem[]>([]);
  const [terminals, setTerminals] = useState<TerminalItem[]>([]);
  const [users, setUsers] = useState<OrgUserItem[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogItem[]>([]);
  const [newTerminalToken, setNewTerminalToken] = useState<string | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const loadSeqRef = useRef(0);

  const loadAll = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    try {
      const [p, s, d, l, pos, t] = await Promise.all([
        apiFetch<OrgProfile>("/organizations/profile"),
        apiFetch<OrgSettings>("/organizations/settings"),
        apiFetch<DepartmentItem[]>("/organizations/departments"),
        apiFetch<LocationItem[]>("/organizations/locations"),
        apiFetch<PositionItem[]>("/organizations/positions"),
        apiFetch<TerminalItem[]>("/terminals"),
      ]);
      const [u, a] = await Promise.all([
        canManageUsers
          ? apiFetch<OrgUserItem[]>("/organizations/users")
          : Promise.resolve([]),
        canViewAudit
          ? apiFetch<AuditLogItem[]>("/organizations/audit-logs")
          : Promise.resolve([]),
      ]);
      if (seq !== loadSeqRef.current) return;
      setProfile(p);
      setSettings(s);
      setDepartments(d);
      setLocations(l);
      setPositions(pos);
      setTerminals(t);
      setUsers(u);
      setAuditLogs(a);
    } catch (err) {
      if (seq === loadSeqRef.current) {
        setError(err instanceof ApiError ? err.message : "Failed to load settings");
      }
    }
  }, [canManageUsers, canViewAudit]);

  useEffect(() => {
    let cancelled = false;
    const seq = ++loadSeqRef.current;
    (async () => {
      try {
        const [p, s, d, l, pos, t] = await Promise.all([
          apiFetch<OrgProfile>("/organizations/profile"),
          apiFetch<OrgSettings>("/organizations/settings"),
          apiFetch<DepartmentItem[]>("/organizations/departments"),
          apiFetch<LocationItem[]>("/organizations/locations"),
          apiFetch<PositionItem[]>("/organizations/positions"),
          apiFetch<TerminalItem[]>("/terminals"),
        ]);
        const [u, a] = await Promise.all([
          canManageUsers
            ? apiFetch<OrgUserItem[]>("/organizations/users")
            : Promise.resolve([]),
          canViewAudit
            ? apiFetch<AuditLogItem[]>("/organizations/audit-logs")
            : Promise.resolve([]),
        ]);
        if (!cancelled && seq === loadSeqRef.current) {
          setProfile(p);
          setSettings(s);
          setDepartments(d);
          setLocations(l);
          setPositions(pos);
          setTerminals(t);
          setUsers(u);
          setAuditLogs(a);
        }
      } catch (err) {
        if (!cancelled && seq === loadSeqRef.current) {
          setError(err instanceof ApiError ? err.message : "Failed to load settings");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [canManageUsers, canViewAudit]);

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile) return;
    setError(null);
    setSavedMsg(null);
    try {
      const updated = await apiFetch<OrgProfile>("/organizations/profile", {
        method: "PATCH",
        body: JSON.stringify({
          name: profile.name,
          contact_person: profile.contact_person,
          business_email: profile.business_email,
          phone_number: profile.phone_number,
          country: profile.country,
          timezone: profile.timezone,
          address: profile.address,
        }),
      });
      setProfile(updated);
      setSavedMsg("Organization profile and timezone updated.");
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to save organization profile");
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settings) return;
    setError(null);
    setSavedMsg(null);
    try {
      await apiFetch("/organizations/settings", {
        method: "PATCH",
        body: JSON.stringify(settings),
      });
      setSavedMsg("Organization attendance settings updated.");
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to save settings");
    }
  };

  const portalUrl =
    profile && typeof window !== "undefined"
      ? `${window.location.origin}/?org=${profile.slug}`
      : profile
        ? `/?org=${profile.slug}`
        : "";

  return (
    <AppShell
      title="Organization Settings"
      subtitle="Manage organization profile, timezone, structure, users, terminals, and audit logs"
    >
      {error && (
        <div className="mb-4 p-3 rounded bg-red-50 border border-red-200 text-xs text-red-800">
          {error}
        </div>
      )}
      {savedMsg && (
        <div className="mb-4 p-3 rounded bg-emerald-50 border border-emerald-200 text-xs text-emerald-900">
          {savedMsg}
        </div>
      )}

      {/* Tabs */}
      <div className="flex flex-wrap gap-2 mb-6 border-b border-[#D5CDBD] pb-3">
        {(
          [
            ["profile", "Profile & Settings"],
            ["structure", "Structure & Terminals"],
            ...(canManageUsers ? [["users", "Users & Roles"]] : []),
            ...(canViewAudit ? [["audit", "Audit Logs"]] : []),
          ] as [SettingsTab, string][]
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

      {newTerminalToken && (
        <div className="mb-6 p-4 rounded-lg bg-[#0F3D3E] text-white border border-[#1A5658] space-y-2">
          <div className="text-sm font-semibold text-[#FFD400]">
            Terminal Token Ready — Copy or Provision Workstation Now
          </div>
          <p className="text-xs text-[#D7E4E4]">
            Authorize a designated organization computer by pasting this token on{" "}
            <code>/</code> or opening the setup link below. It will not be shown again.
          </p>
          <div className="flex flex-wrap items-center gap-2 bg-[#0A2B2C] p-2.5 rounded font-mono text-xs">
            <span className="flex-1 break-all">{newTerminalToken}</span>
            <button
              type="button"
              onClick={() => {
                navigator.clipboard.writeText(newTerminalToken);
                setSavedMsg("Terminal token copied.");
              }}
              className="px-2.5 py-1 rounded bg-[#FFD400] text-[#0F3D3E] font-semibold inline-flex items-center gap-1"
            >
              <Copy className="w-3.5 h-3.5" /> Copy Token
            </button>
            {profile && (
              <button
                type="button"
                onClick={() => {
                  const link = `${window.location.origin}/?org=${profile.slug}&terminal_token=${encodeURIComponent(newTerminalToken)}`;
                  navigator.clipboard.writeText(link);
                  setSavedMsg("Terminal setup link copied.");
                }}
                className="px-2.5 py-1 rounded bg-[#165254] text-white border border-[#2C7B7D] font-semibold inline-flex items-center gap-1"
              >
                <Copy className="w-3.5 h-3.5" /> Copy Setup Link
              </button>
            )}
          </div>
        </div>
      )}

      {tab === "profile" && (
        <div className="space-y-6">
          {profile && (
            <div className="bg-[#0F3D3E] text-white rounded-lg p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <div className="text-xs text-[#A9CECB] uppercase tracking-wider font-semibold flex items-center gap-1.5">
                  <Globe className="w-3.5 h-3.5 text-[#FFD400]" /> Employee Attendance Portal URL
                </div>
                <div className="font-mono text-sm mt-1 break-all text-[#FFD400]">
                  {portalUrl}
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard.writeText(portalUrl);
                  setSavedMsg("Attendance portal link copied.");
                }}
                className="shrink-0 inline-flex items-center gap-1.5 px-4 py-2 rounded bg-[#FFD400] text-[#0F3D3E] text-xs font-semibold hover:bg-[#E6BF00]"
              >
                <Copy className="w-3.5 h-3.5" /> Copy Link
              </button>
            </div>
          )}

          {profile && (
            <form
              onSubmit={handleSaveProfile}
              className="bg-white rounded-lg border border-[#D5CDBD] p-5 space-y-4"
            >
              <h2 className="text-sm font-semibold text-[#0F3D3E] flex items-center gap-2">
                <Building2 className="w-4 h-4" /> Organization Profile & Timezone
              </h2>
              <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs text-[#546A6B] mb-1">Organization Name</label>
                  <input
                    required
                    value={profile.name}
                    onChange={(e) => setProfile({ ...profile, name: e.target.value })}
                    className="w-full px-3 py-2 text-sm rounded border border-[#D5CDBD]"
                  />
                </div>
                <div>
                  <label className="block text-xs text-[#546A6B] mb-1">IANA Timezone</label>
                  <input
                    required
                    value={profile.timezone}
                    onChange={(e) => setProfile({ ...profile, timezone: e.target.value })}
                    placeholder="Africa/Addis_Ababa"
                    className="w-full px-3 py-2 text-sm rounded border border-[#D5CDBD]"
                  />
                </div>
                <div>
                  <label className="block text-xs text-[#546A6B] mb-1">Country</label>
                  <input
                    required
                    value={profile.country}
                    onChange={(e) => setProfile({ ...profile, country: e.target.value })}
                    className="w-full px-3 py-2 text-sm rounded border border-[#D5CDBD]"
                  />
                </div>
                <div>
                  <label className="block text-xs text-[#546A6B] mb-1">Contact Person</label>
                  <input
                    required
                    value={profile.contact_person}
                    onChange={(e) =>
                      setProfile({ ...profile, contact_person: e.target.value })
                    }
                    className="w-full px-3 py-2 text-sm rounded border border-[#D5CDBD]"
                  />
                </div>
                <div>
                  <label className="block text-xs text-[#546A6B] mb-1">Business Email</label>
                  <input
                    required
                    type="email"
                    value={profile.business_email}
                    onChange={(e) =>
                      setProfile({ ...profile, business_email: e.target.value })
                    }
                    className="w-full px-3 py-2 text-sm rounded border border-[#D5CDBD]"
                  />
                </div>
                <div>
                  <label className="block text-xs text-[#546A6B] mb-1">Phone Number</label>
                  <input
                    required
                    value={profile.phone_number}
                    onChange={(e) =>
                      setProfile({ ...profile, phone_number: e.target.value })
                    }
                    className="w-full px-3 py-2 text-sm rounded border border-[#D5CDBD]"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs text-[#546A6B] mb-1">Address</label>
                <input
                  value={profile.address || ""}
                  onChange={(e) => setProfile({ ...profile, address: e.target.value })}
                  className="w-full px-3 py-2 text-sm rounded border border-[#D5CDBD]"
                />
              </div>
              <button
                type="submit"
                className="px-4 py-2 rounded bg-[#0F3D3E] text-white text-sm font-semibold hover:bg-[#165254]"
              >
                Save Profile
              </button>
            </form>
          )}

          {settings && (
            <form
              onSubmit={handleSaveSettings}
              className="bg-white rounded-lg border border-[#D5CDBD] p-5 space-y-4"
            >
              <h2 className="text-sm font-semibold text-[#0F3D3E]">
                Organization Default Settings
              </h2>
              <div className="grid sm:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs text-[#546A6B] mb-1">
                    Default Grace Period (min)
                  </label>
                  <input
                    type="number"
                    value={settings.default_grace_period_minutes}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        default_grace_period_minutes: Number(e.target.value),
                      })
                    }
                    className="w-full px-3 py-2 text-sm rounded border border-[#D5CDBD]"
                  />
                </div>
                <div>
                  <label className="block text-xs text-[#546A6B] mb-1">
                    Expected Work Minutes / Day
                  </label>
                  <input
                    type="number"
                    value={settings.default_expected_work_minutes}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        default_expected_work_minutes: Number(e.target.value),
                      })
                    }
                    className="w-full px-3 py-2 text-sm rounded border border-[#D5CDBD]"
                  />
                </div>
                <div>
                  <label className="block text-xs text-[#546A6B] mb-1">
                    Terminal Auto-Reset (sec)
                  </label>
                  <input
                    type="number"
                    value={settings.terminal_reset_delay_seconds}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        terminal_reset_delay_seconds: Number(e.target.value),
                      })
                    }
                    className="w-full px-3 py-2 text-sm rounded border border-[#D5CDBD]"
                  />
                </div>
              </div>
              <div className="flex flex-wrap gap-6 text-xs text-[#0F3D3E]">
                <label className="inline-flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={settings.break_tracking_enabled}
                    onChange={(e) =>
                      setSettings({ ...settings, break_tracking_enabled: e.target.checked })
                    }
                  />
                  Enable Break Tracking
                </label>
                <label className="inline-flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={settings.overtime_enabled}
                    onChange={(e) =>
                      setSettings({ ...settings, overtime_enabled: e.target.checked })
                    }
                  />
                  Enable Overtime Calculation
                </label>
                <label className="inline-flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={settings.overtime_requires_approval}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        overtime_requires_approval: e.target.checked,
                      })
                    }
                  />
                  Overtime Requires Approval
                </label>
              </div>
              <button
                type="submit"
                className="px-4 py-2 rounded bg-[#FFD400] text-[#0F3D3E] text-sm font-semibold hover:bg-[#E6BF00]"
              >
                Save Defaults
              </button>
            </form>
          )}
        </div>
      )}

      {tab === "structure" && (
        <OrgStructurePanels
          departments={departments}
          locations={locations}
          positions={positions}
          terminals={terminals}
          onReload={loadAll}
          onError={(msg) => {
            setSavedMsg(null);
            setError(msg);
          }}
          onNotice={(msg) => {
            setError(null);
            setSavedMsg(msg);
          }}
          onNewTerminalToken={(token) => setNewTerminalToken(token)}
        />
      )}

      {tab === "users" && canManageUsers && (
        <OrgUsersPanel
          currentUserId={user?.id || ""}
          users={users}
          departments={departments}
          onReload={loadAll}
          onError={(msg) => {
            setSavedMsg(null);
            setError(msg);
          }}
          onNotice={(msg) => {
            setError(null);
            setSavedMsg(msg);
          }}
        />
      )}

      {tab === "audit" && canViewAudit && <OrgAuditLogsPanel logs={auditLogs} />}
    </AppShell>
  );
}
