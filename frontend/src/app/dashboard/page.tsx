"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Coffee,
  Users,
} from "lucide-react";
import { AppShell } from "@/components/ui/AppShell";
import { StatusBadge } from "@/components/ui/StatusBadge";
import { ApiError, apiFetch } from "@/lib/api";
import { useAuth } from "@/lib/auth-context";
import { formatTimeInTimezone } from "@/lib/timezone";

interface DashboardMetrics {
  total_active_employees: number;
  present_today: number;
  absent_today: number;
  late_today: number;
  currently_working: number;
  stale_open_sessions: number;
  currently_on_break: number;
  incomplete_attendance: number;
  approved_leave_today: number;
  daily_trend: { date: string; present: number; late: number; absent: number }[];
  department_comparison: {
    department: string;
    total: number;
    present: number;
    late: number;
  }[];
}

interface AttendanceSession {
  id: string;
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
  net_minutes: number;
}

export default function DashboardPage() {
  const { user, hasPermission } = useAuth();
  const isManagerView =
    hasPermission("attendance:view_all") ||
    hasPermission("attendance:view_department");

  const [metrics, setMetrics] = useState<DashboardMetrics | null>(null);
  const [sessions, setSessions] = useState<AttendanceSession[]>([]);
  const [error, setError] = useState<string | null>(null);

  const userId = user?.id ?? null;

  useEffect(() => {
    if (!userId || !isManagerView) return;
    let cancelled = false;
    (async () => {
      try {
        const [m, s] = await Promise.all([
          apiFetch<DashboardMetrics>("/attendance/dashboard"),
          apiFetch<AttendanceSession[]>("/attendance/sessions?limit=25"),
        ]);
        if (!cancelled) {
          setMetrics(m);
          setSessions(s);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof ApiError ? err.message : "Failed to load dashboard");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [userId, isManagerView]);

  if (!isManagerView) {
    return (
      <AppShell
        title="Administrative Portal"
        subtitle="Workforce attendance overview requires supervisor or administrator permissions"
      >
        <div className="bg-white rounded-lg border border-[#D5CDBD] p-6 max-w-2xl">
          <h2 className="text-sm font-semibold text-[#0F3D3E]">
            Self-Service Attendance Is Disabled
          </h2>
          <p className="text-xs text-[#546A6B] mt-2 leading-relaxed">
            Employees cannot check in, check out, or record attendance from personal devices or this dashboard.
            Daily check-in and check-out must be submitted on an authorized organization attendance terminal.
          </p>
        </div>
      </AppShell>
    );
  }

  const statCards = [
    { label: "Active Employees", value: metrics?.total_active_employees ?? 0, Icon: Users, accent: false },
    { label: "Present Today", value: metrics?.present_today ?? 0, Icon: CheckCircle2, accent: true },
    { label: "Currently Working", value: metrics?.currently_working ?? 0, Icon: Clock, accent: false },
    { label: "Late Today", value: metrics?.late_today ?? 0, Icon: AlertTriangle, accent: false },
    { label: "Absent Today", value: metrics?.absent_today ?? 0, Icon: AlertTriangle, accent: false },
    { label: "On Break", value: metrics?.currently_on_break ?? 0, Icon: Coffee, accent: false },
    { label: "Incomplete", value: metrics?.incomplete_attendance ?? 0, Icon: AlertTriangle, accent: false },
    { label: "Approved Leave", value: metrics?.approved_leave_today ?? 0, Icon: Users, accent: false },
  ];

  return (
    <AppShell
      title="Workforce Attendance Overview"
      subtitle="Real-time attendance status, trends, and department metrics"
    >
      {error && (
        <div className="mb-4 p-3 rounded bg-red-50 border border-red-200 text-xs text-red-800">
          {error}
        </div>
      )}

      {(metrics?.stale_open_sessions ?? 0) > 0 && (
        <div className="mb-5 p-3.5 rounded-lg bg-amber-50 border border-amber-300 text-amber-950 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xs font-medium">
            <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
            <span>
              <strong>{metrics?.stale_open_sessions}</strong> stale open attendance{" "}
              {metrics?.stale_open_sessions === 1 ? "session" : "sessions"} from previous work dates require manager resolution.
            </span>
          </div>
          <Link
            href="/attendance"
            className="text-xs font-semibold px-3 py-1.5 rounded bg-[#0F3D3E] text-white hover:bg-[#165254]"
          >
            Review Open Sessions
          </Link>
        </div>
      )}

      {/* 8 KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
        {statCards.map((card) => {
          const Icon = card.Icon;
          return (
            <div
              key={card.label}
              className={`rounded-lg border p-4 ${
                card.accent
                  ? "bg-[#0F3D3E] text-white border-[#0F3D3E]"
                  : "bg-white text-[#0F3D3E] border-[#D5CDBD]"
              }`}
            >
              <div className="flex items-center justify-between mb-2">
                <span
                  className={`text-xs font-medium ${
                    card.accent ? "text-[#D7E4E4]" : "text-[#546A6B]"
                  }`}
                >
                  {card.label}
                </span>
                <Icon
                  className={`w-4 h-4 ${
                    card.accent ? "text-[#FFD400]" : "text-[#0F3D3E]"
                  }`}
                />
              </div>
              <div className="text-2xl font-bold tabular-nums">{card.value}</div>
            </div>
          );
        })}
      </div>

      {/* Charts */}
      <div className="grid lg:grid-cols-2 gap-6 mb-6">
        <div className="bg-white rounded-lg border border-[#D5CDBD] p-5">
          <h2 className="text-sm font-semibold text-[#0F3D3E] mb-4">
            7-Day Attendance Trend
          </h2>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={metrics?.daily_trend || []}>
                <CartesianGrid strokeDasharray="3 3" stroke="#EAE5DC" />
                <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                <YAxis tick={{ fontSize: 11 }} allowDecimals={false} />
                <Tooltip />
                <Legend />
                <Bar dataKey="present" name="Present" fill="#0F3D3E" radius={[3, 3, 0, 0]} />
                <Bar dataKey="late" name="Late" fill="#FFD400" radius={[3, 3, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="bg-white rounded-lg border border-[#D5CDBD] p-5">
          <h2 className="text-sm font-semibold text-[#0F3D3E] mb-4">
            Department Attendance Today
          </h2>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={metrics?.department_comparison || []}>
                <CartesianGrid strokeDasharray="3 3" stroke="#EAE5DC" />
                <XAxis dataKey="department" tick={{ fontSize: 11 }} />
                <YAxis tick={{ fontSize: 11 }} allowDecimals={false} />
                <Tooltip />
                <Legend />
                <Bar dataKey="total" name="Total Staff" fill="#C9C0B1" radius={[3, 3, 0, 0]} />
                <Bar dataKey="present" name="Present" fill="#0F3D3E" radius={[3, 3, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Live Attendance Table */}
      <div className="bg-white rounded-lg border border-[#D5CDBD] overflow-hidden">
        <div className="px-6 py-4 border-b border-[#D5CDBD] flex items-center justify-between">
          <h2 className="text-sm font-semibold text-[#0F3D3E]">
            Live Attendance Overview
          </h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-[#F4F1EA] text-[#0F3D3E] text-xs uppercase">
              <tr>
                <th className="text-left px-6 py-3">Employee</th>
                <th className="text-left px-6 py-3">ID</th>
                <th className="text-left px-6 py-3">Department</th>
                <th className="text-left px-6 py-3">Shift</th>
                <th className="text-left px-6 py-3">Check In</th>
                <th className="text-left px-6 py-3">Check Out</th>
                <th className="text-left px-6 py-3">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EAE5DC]">
              {sessions.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-6 py-8 text-center text-xs text-[#546A6B]">
                    No attendance sessions recorded yet.
                  </td>
                </tr>
              ) : (
                sessions.map((s) => (
                  <tr key={s.id} className="hover:bg-[#FAF9F6]">
                    <td className="px-6 py-3 font-medium text-[#0F3D3E]">
                      {s.employee_name}
                    </td>
                    <td className="px-6 py-3 font-mono text-xs">{s.employee_code}</td>
                    <td className="px-6 py-3 text-[#546A6B]">
                      {s.department_name || "Unassigned"}
                    </td>
                    <td className="px-6 py-3 text-[#546A6B]">
                      {s.shift_name ? (
                        s.shift_name
                      ) : (
                        <span className="inline-flex px-2 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 text-xs font-medium">
                          Unassigned
                        </span>
                      )}
                    </td>
                    <td className="px-6 py-3">
                      {formatTimeInTimezone(s.check_in_at, user?.organization_timezone)}
                    </td>
                    <td className="px-6 py-3">
                      {s.check_out_at ? (
                        formatTimeInTimezone(s.check_out_at, user?.organization_timezone)
                      ) : s.is_stale_open ? (
                        <span className="inline-flex px-2 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-300 text-xs font-medium">
                          Stale Open
                        </span>
                      ) : (
                        "Active"
                      )}
                    </td>
                    <td className="px-6 py-3">
                      <StatusBadge status={s.status} />
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </AppShell>
  );
}
