"use client";

import React, { useEffect, useState } from "react";
import { Download } from "lucide-react";
import { AppShell } from "@/components/ui/AppShell";
import { StatusBadge } from "@/components/ui/StatusBadge";
import { ApiError, apiDownload, apiFetch } from "@/lib/api";
import { useAuth } from "@/lib/auth-context";
import {
  formatTimeInTimezone,
  getCalendarPartsInTimezone,
} from "@/lib/timezone";

export default function ReportsPage() {
  const { user } = useAuth();
  const orgTimezone = user?.organization_timezone;

  const [tab, setTab] = useState<"daily" | "monthly">("daily");
  const [reportDate, setReportDate] = useState("");
  const [year, setYear] = useState(0);
  const [month, setMonth] = useState(0);
  const [rows, setRows] = useState<Record<string, unknown>[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    (async () => {
      try {
        const defaults = getCalendarPartsInTimezone(orgTimezone);
        const targetDate = reportDate || defaults.date;
        const targetYear = year || defaults.year;
        const targetMonth = month || defaults.month;
        const data =
          tab === "daily"
            ? await apiFetch<Record<string, unknown>[]>(
                `/reports/daily?report_date=${targetDate}`
              )
            : await apiFetch<Record<string, unknown>[]>(
                `/reports/monthly?year=${targetYear}&month=${targetMonth}`
              );
        if (!cancelled) {
          if (!reportDate) setReportDate(targetDate);
          if (!year) setYear(targetYear);
          if (!month) setMonth(targetMonth);
          setRows(data);
          setError(null);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof ApiError ? err.message : "Failed to load report");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user, orgTimezone, tab, reportDate, year, month]);

  const handleExport = async (format: "csv" | "xlsx") => {
    try {
      const defaults = getCalendarPartsInTimezone(orgTimezone);
      const targetDate = reportDate || defaults.date;
      const targetYear = year || defaults.year;
      const targetMonth = month || defaults.month;
      if (tab === "daily") {
        await apiDownload(
          `/reports/daily/export?report_date=${targetDate}&format=${format}`,
          `daily_attendance_${targetDate}.${format}`
        );
      } else {
        await apiDownload(
          `/reports/monthly/export?year=${targetYear}&month=${targetMonth}&format=${format}`,
          `monthly_attendance_${targetYear}_${targetMonth}.${format}`
        );
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Export failed");
    }
  };

  return (
    <AppShell
      title="Reports & Exports"
      subtitle="Generate daily and monthly attendance reports in CSV and Excel formats"
    >
      {error && (
        <div className="mb-4 p-3 rounded bg-red-50 border border-red-200 text-xs text-red-800">
          {error}
        </div>
      )}

      <div className="bg-white rounded-lg border border-[#D5CDBD] p-4 mb-6 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-2">
          <button
            onClick={() => setTab("daily")}
            className={`px-4 py-2 rounded-md text-sm font-medium ${
              tab === "daily"
                ? "bg-[#0F3D3E] text-white"
                : "bg-[#F4F1EA] text-[#0F3D3E]"
            }`}
          >
            Daily Report
          </button>
          <button
            onClick={() => setTab("monthly")}
            className={`px-4 py-2 rounded-md text-sm font-medium ${
              tab === "monthly"
                ? "bg-[#0F3D3E] text-white"
                : "bg-[#F4F1EA] text-[#0F3D3E]"
            }`}
          >
            Monthly Summary
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {tab === "daily" ? (
            <input
              type="date"
              value={reportDate}
              onChange={(e) => setReportDate(e.target.value)}
              className="px-3 py-2 text-sm rounded border border-[#D5CDBD]"
            />
          ) : (
            <div className="flex gap-2">
              <input
                type="number"
                value={year || ""}
                onChange={(e) => setYear(Number(e.target.value))}
                className="w-24 px-3 py-2 text-sm rounded border border-[#D5CDBD]"
              />
              <select
                value={month || 1}
                onChange={(e) => setMonth(Number(e.target.value))}
                className="px-3 py-2 text-sm rounded border border-[#D5CDBD]"
              >
                {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
                  <option key={m} value={m}>
                    Month {m}
                  </option>
                ))}
              </select>
            </div>
          )}

          <button
            onClick={() => handleExport("csv")}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded border border-[#0F3D3E] text-[#0F3D3E] text-sm font-medium hover:bg-[#F4F1EA]"
          >
            <Download className="w-4 h-4" /> CSV
          </button>
          <button
            onClick={() => handleExport("xlsx")}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded bg-[#FFD400] text-[#0F3D3E] text-sm font-semibold hover:bg-[#E6BF00]"
          >
            <Download className="w-4 h-4" /> Excel (.xlsx)
          </button>
        </div>
      </div>

      <div className="bg-white rounded-lg border border-[#D5CDBD] overflow-hidden">
        <div className="overflow-x-auto">
          {rows.length === 0 ? (
            <div className="p-8 text-center text-xs text-[#546A6B]">
              No report data for the selected period.
            </div>
          ) : (
            <table className="w-full text-sm">
              <thead className="bg-[#F4F1EA] text-xs uppercase text-[#0F3D3E]">
                <tr>
                  {Object.keys(rows[0]).map((col) => (
                    <th key={col} className="text-left px-4 py-3">
                      {col.replace(/_/g, " ")}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EAE5DC]">
                {rows.map((row, idx) => (
                  <tr key={idx}>
                    {Object.entries(row).map(([key, val]) => (
                      <td key={key} className="px-4 py-3">
                        {key === "status" ? (
                          <StatusBadge status={String(val)} />
                        ) : key === "check_in_at" || key === "check_out_at" ? (
                          val ? (
                            formatTimeInTimezone(String(val), orgTimezone)
                          ) : (
                            "—"
                          )
                        ) : (
                          String(val ?? "—")
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </AppShell>
  );
}
