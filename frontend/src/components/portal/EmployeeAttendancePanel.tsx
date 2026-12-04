"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  LogIn,
  LogOut,
  MonitorSmartphone,
  ShieldAlert,
  Unplug,
  UserCheck,
} from "lucide-react";
import { AUTH_CLEARED_EVENT, ApiError, apiFetch } from "@/lib/api";
import { resolvePortalOrganizationHeading } from "@/lib/timezone";
import PortalLiveClock from "./PortalLiveClock";

export interface PortalShiftOption {
  id: string;
  name: string;
  shift_type: string;
  start_time: string;
  end_time: string;
  crosses_midnight: boolean;
}

export interface PortalContextData {
  organization_name: string;
  organization_slug: string;
  organization_timezone: string;
  terminal_name: string;
  location_name: string | null;
  shifts: PortalShiftOption[];
  server_time_utc: string;
}

interface PunchResponse {
  action: "check_in" | "check_out";
  employee_name: string;
  employee_code: string;
  recorded_at_utc: string;
  status: string;
  message: string;
  session_id: string;
  gross_minutes: number;
  break_minutes: number;
  net_minutes: number;
}

interface EmployeeAttendancePanelProps {
  initialOrgSlug: string;
  initialTerminalToken?: string;
  isExpanded: boolean;
  isCompressed: boolean;
  onActivate: () => void;
}

const TERMINAL_STORAGE_KEY = "noram_terminal_token";

function formatRecordedTime(isoUtc: string, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      month: "short",
      day: "numeric",
    }).format(new Date(isoUtc));
  } catch {
    return new Date(isoUtc).toLocaleTimeString();
  }
}

export const EmployeeAttendancePanel = React.memo(function EmployeeAttendancePanel({
  initialOrgSlug,
  initialTerminalToken = "",
  isExpanded,
  isCompressed,
  onActivate,
}: EmployeeAttendancePanelProps) {
  const trimmedSlug = initialOrgSlug.trim().toLowerCase();
  const trimmedUrlToken = initialTerminalToken.trim();

  const [terminalToken, setTerminalToken] = useState("");
  const [tokenInput, setTokenInput] = useState(trimmedUrlToken);
  const [portalContext, setPortalContext] = useState<PortalContextData | null>(null);
  const [loadingContext, setLoadingContext] = useState(false);
  const [terminalError, setTerminalError] = useState<string | null>(null);

  const [shiftId, setShiftId] = useState("");
  const [employeeCode, setEmployeeCode] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);

  const [submittingAction, setSubmittingAction] = useState<"check_in" | "check_out" | null>(
    null
  );
  const [feedback, setFeedback] = useState<PunchResponse | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const formRef = useRef<HTMLFormElement | null>(null);
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wasExpandedRef = useRef(isExpanded);

  const resetAttendanceForm = useCallback(() => {
    setShiftId("");
    setEmployeeCode("");
    setPassword("");
    setShowPassword(false);
    formRef.current?.reset();
  }, []);

  useEffect(() => {
    let cancelled = false;
    const stored =
      typeof window !== "undefined" ? localStorage.getItem(TERMINAL_STORAGE_KEY) || "" : "";
    const candidate = trimmedUrlToken || stored;

    if (!candidate) {
      return;
    }

    (async () => {
      if (!cancelled) {
        setLoadingContext(true);
        setTerminalError(null);
      }
      try {
        const query = trimmedSlug ? `?org=${encodeURIComponent(trimmedSlug)}` : "";
        const data = await apiFetch<PortalContextData>(
          `/attendance/portal/context${query}`,
          { skipAuth: true, terminalToken: candidate }
        );
        if (typeof window !== "undefined") {
          localStorage.setItem(TERMINAL_STORAGE_KEY, candidate);
          if (trimmedUrlToken) {
            const url = new URL(window.location.href);
            url.searchParams.delete("terminal_token");
            url.searchParams.delete("token");
            if (!url.searchParams.get("org")) {
              url.searchParams.set("org", data.organization_slug);
            }
            window.history.replaceState({}, "", url.toString());
          }
        }
        if (!cancelled) {
          setTerminalToken(candidate);
          setTokenInput("");
          setPortalContext(data);
          setTerminalError(null);
          resetAttendanceForm();
        }
      } catch (err) {
        if (typeof window !== "undefined" && !trimmedUrlToken) {
          localStorage.removeItem(TERMINAL_STORAGE_KEY);
        }
        if (!cancelled) {
          setTerminalToken("");
          setPortalContext(null);
          setTerminalError(
            err instanceof ApiError
              ? err.message
              : "Terminal authorization failed. Contact your organization administrator."
          );
        }
      } finally {
        if (!cancelled) {
          setLoadingContext(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [trimmedSlug, trimmedUrlToken, resetAttendanceForm]);

  useEffect(() => {
    return () => {
      if (resetTimerRef.current) {
        clearTimeout(resetTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    formRef.current?.reset();
    const handlePageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        resetAttendanceForm();
        setFeedback(null);
        setSubmitError(null);
      }
    };
    const handleAuthCleared = () => {
      resetAttendanceForm();
      setFeedback(null);
      setSubmitError(null);
    };
    window.addEventListener("pageshow", handlePageShow);
    window.addEventListener(AUTH_CLEARED_EVENT, handleAuthCleared);
    return () => {
      window.removeEventListener("pageshow", handlePageShow);
      window.removeEventListener(AUTH_CLEARED_EVENT, handleAuthCleared);
    };
  }, [resetAttendanceForm]);

  useEffect(() => {
    if (wasExpandedRef.current && !isExpanded) {
      Promise.resolve().then(() => {
        resetAttendanceForm();
        setFeedback(null);
        setSubmitError(null);
      });
    }
    wasExpandedRef.current = isExpanded;
  }, [isExpanded, resetAttendanceForm]);

  const handleAuthorizeTerminal = async (e: React.FormEvent) => {
    e.preventDefault();
    onActivate();
    const candidate = tokenInput.trim();
    if (!candidate) return;

    setLoadingContext(true);
    setTerminalError(null);
    setFeedback(null);
    setSubmitError(null);

    try {
      const query = trimmedSlug ? `?org=${encodeURIComponent(trimmedSlug)}` : "";
      const data = await apiFetch<PortalContextData>(
        `/attendance/portal/context${query}`,
        { skipAuth: true, terminalToken: candidate }
      );
      localStorage.setItem(TERMINAL_STORAGE_KEY, candidate);
      setTerminalToken(candidate);
      setTokenInput("");
      setPortalContext(data);
      resetAttendanceForm();
    } catch (err) {
      setTerminalToken("");
      setPortalContext(null);
      setTerminalError(
        err instanceof ApiError
          ? err.message
          : "Unable to authorize this workstation. Verify your terminal token."
      );
    } finally {
      setLoadingContext(false);
    }
  };

  const handleDisconnectTerminal = () => {
    localStorage.removeItem(TERMINAL_STORAGE_KEY);
    setTerminalToken("");
    setTokenInput("");
    setPortalContext(null);
    setTerminalError(null);
    setFeedback(null);
    setSubmitError(null);
    resetAttendanceForm();
  };

  const handlePunch = async (action: "check_in" | "check_out") => {
    onActivate();
    if (!portalContext || !terminalToken) return;
    if (!shiftId) {
      setSubmitError("Please select your assigned shift first.");
      return;
    }
    if (!employeeCode.trim() || !password) {
      setSubmitError("Please enter both your Employee ID and Password.");
      return;
    }

    if (resetTimerRef.current) {
      clearTimeout(resetTimerRef.current);
      resetTimerRef.current = null;
    }

    setSubmitError(null);
    setFeedback(null);
    setSubmittingAction(action);

    const endpoint =
      action === "check_in"
        ? "/attendance/portal/check-in"
        : "/attendance/portal/check-out";

    try {
      const response = await apiFetch<PunchResponse>(endpoint, {
        method: "POST",
        skipAuth: true,
        terminalToken,
        body: JSON.stringify({
          organization_slug: portalContext.organization_slug,
          shift_id: shiftId,
          employee_code: employeeCode.trim(),
          password,
        }),
      });

      setFeedback(response);
      // Automatically reset form fields for the next employee only after confirmed backend success
      resetAttendanceForm();

      resetTimerRef.current = setTimeout(() => {
        setFeedback(null);
      }, 7000);
    } catch (err) {
      if (
        err instanceof ApiError &&
        err.status === 401 &&
        err.message.toLowerCase().includes("terminal")
      ) {
        localStorage.removeItem(TERMINAL_STORAGE_KEY);
        setTerminalToken("");
        setPortalContext(null);
        setTerminalError(err.message);
        resetAttendanceForm();
        return;
      }
      setSubmitError(
        err instanceof ApiError
          ? err.message
          : "Attendance submission failed. Please verify your details."
      );
    } finally {
      setSubmittingAction(null);
    }
  };

  if (isCompressed) {
    return (
      <div
        onClick={onActivate}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onActivate();
          }
        }}
        className="h-full w-full bg-[#0E3A38] text-white p-6 flex flex-col items-center justify-center text-center cursor-pointer transition-colors hover:bg-[#124643] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#FFD400]"
      >
        <div className="w-12 h-12 rounded-xl bg-[#165250] border border-[#246E6A] text-[#FFD400] flex items-center justify-center mb-4">
          <UserCheck className="w-6 h-6" />
        </div>
        <span className="text-[11px] font-semibold uppercase tracking-widest text-[#9FC5C3] mb-1">
          Staff Terminal
        </span>
        <h2 className="text-lg font-bold tracking-tight mb-2">Employee Attendance</h2>
        <p className="text-xs text-[#B8D6D4] max-w-[180px] mb-5 leading-relaxed">
          {portalContext
            ? `${resolvePortalOrganizationHeading(portalContext.organization_name)} (${portalContext.terminal_name})`
            : "Authorized organization workstation attendance."}
        </p>
        <span className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#FFD400] text-[#0E3A38] text-xs font-semibold">
          Open Portal
          <ArrowRight className="w-3.5 h-3.5" />
        </span>
      </div>
    );
  }

  return (
    <div
      onClick={onActivate}
      className="h-full w-full bg-[#0E3A38] text-white p-6 sm:p-8 lg:p-10 flex flex-col justify-center"
    >
      <div
        className={`w-full mx-auto transition-[max-width] duration-300 ease-out ${
          isExpanded ? "max-w-xl" : "max-w-md"
        }`}
      >
        <div className="flex flex-wrap items-start justify-between gap-3 mb-5">
          <span
            data-testid="portal-terminal-badge"
            className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#165250] border border-[#246E6A] text-[#FFD400] text-xs font-semibold tracking-wide shadow-sm"
          >
            <UserCheck className="w-3.5 h-3.5 shrink-0" />
            Employee Attendance Terminal
          </span>
          {portalContext && (
            <PortalLiveClock
              timeZone={portalContext.organization_timezone}
              serverTimeUtc={portalContext.server_time_utc}
            />
          )}
        </div>

        <h1
          data-testid="portal-organization-heading"
          className="text-2xl sm:text-3xl font-bold tracking-tight mb-2"
        >
          {portalContext
            ? resolvePortalOrganizationHeading(portalContext.organization_name)
            : "Authorized Workstation Attendance"}
        </h1>
        <p className="text-sm text-[#C3DCDA] mb-6 leading-relaxed">
          {portalContext
            ? "Select your assigned shift, enter your Employee ID and password, then choose Check In or Check Out."
            : "Attendance can only be submitted on an organization-registered workstation. An administrator must authorize this device first."}
        </p>

        {/* Unregistered Device / Terminal Authorization Form */}
        {!portalContext && !loadingContext && (
          <form
            onSubmit={handleAuthorizeTerminal}
            onClick={(e) => e.stopPropagation()}
            className="mb-5 p-5 rounded-xl bg-[#0A2D2B] border border-[#1E5956] space-y-4 shadow-lg"
          >
            <div className="flex items-start gap-2.5 text-xs text-[#D5E9E8] bg-[#124542] border border-[#276B67] rounded-lg p-3">
              <ShieldAlert className="w-4 h-4 shrink-0 text-[#FFD400] mt-0.5" />
              <span>
                Personal phones and unregistered browsers cannot record attendance. Ask your
                Organization Admin to register this device under Settings → Terminals and enter
                its terminal token below.
              </span>
            </div>

            {terminalError && (
              <div className="flex items-start gap-2 text-xs text-red-200 bg-red-950/60 border border-red-700/60 rounded-lg p-3">
                <AlertCircle className="w-4 h-4 shrink-0 text-red-300 mt-0.5" />
                <span>{terminalError}</span>
              </div>
            )}

            <div>
              <label
                htmlFor="terminal-token-input"
                className="block text-xs font-medium text-[#D5E9E8] mb-1.5"
              >
                Organization Terminal Token
              </label>
              <div className="relative">
                <MonitorSmartphone className="w-4 h-4 text-[#8AB7B4] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="terminal-token-input"
                  name="terminal_registration_token"
                  type="password"
                  autoComplete="new-password"
                  data-1p-ignore="true"
                  data-lpignore="true"
                  data-bwignore="true"
                  data-form-type="other"
                  required
                  value={tokenInput}
                  onFocus={onActivate}
                  onChange={(e) => setTokenInput(e.target.value)}
                  placeholder="ntk_..."
                  className="w-full pl-9 pr-3 py-2.5 text-sm font-mono rounded-lg bg-[#124542] border border-[#276B67] text-white placeholder-[#7DA8A5] focus:outline-none focus:border-[#FFD400]"
                />
              </div>
            </div>

            <button
              type="submit"
              className="w-full py-2.5 px-4 rounded-lg bg-[#FFD400] text-[#0E3A38] font-semibold text-sm hover:bg-[#E6BF00] transition-colors cursor-pointer"
            >
              Authorize Attendance Terminal
            </button>
          </form>
        )}

        {loadingContext && (
          <div className="p-6 rounded-xl bg-[#0A2D2B] border border-[#1E5956] text-sm text-[#B8D6D4] flex items-center gap-3">
            <div className="w-4 h-4 rounded-full border-2 border-[#FFD400] border-t-transparent animate-spin" />
            <span>Verifying workstation authorization...</span>
          </div>
        )}

        {portalContext && !loadingContext && (
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-[#0A2D2B] border border-[#1E5956] rounded-xl p-5 sm:p-6 space-y-4 shadow-lg"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#1E5956] text-xs text-[#B8D6D4]">
              <div className="inline-flex items-center gap-1.5">
                <MonitorSmartphone className="w-3.5 h-3.5 text-[#FFD400]" />
                <span className="font-medium text-white">{portalContext.terminal_name}</span>
                {portalContext.location_name && (
                  <span>• {portalContext.location_name}</span>
                )}
              </div>
              <button
                type="button"
                onClick={handleDisconnectTerminal}
                className="inline-flex items-center gap-1 text-[11px] text-[#9FC5C3] hover:text-white cursor-pointer"
              >
                <Unplug className="w-3 h-3" /> Disconnect
              </button>
            </div>

            <AnimatePresence mode="wait">
              {feedback && (
                <motion.div
                  key={`ok-${feedback.session_id}-${feedback.action}`}
                  initial={{ opacity: 0, y: -6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{ duration: 0.2 }}
                  className="p-3.5 rounded-lg bg-emerald-950/70 border border-emerald-500/60 text-emerald-100 text-xs space-y-1"
                >
                  <div className="flex items-center gap-2 font-semibold text-sm text-emerald-200">
                    <CheckCircle2 className="w-4 h-4 shrink-0 text-[#FFD400]" />
                    <span>{feedback.message}</span>
                  </div>
                  <div className="pl-6 text-emerald-200/90 flex flex-wrap gap-x-3 gap-y-0.5">
                    <span>ID: {feedback.employee_code}</span>
                    <span>Status: {feedback.status.replace("_", " ")}</span>
                    <span>
                      Time:{" "}
                      {formatRecordedTime(
                        feedback.recorded_at_utc,
                        portalContext.organization_timezone
                      )}
                    </span>
                    {feedback.action === "check_out" && (
                      <span>Net worked: {feedback.net_minutes} min</span>
                    )}
                  </div>
                </motion.div>
              )}

              {submitError && (
                <motion.div
                  key={`err-${submitError}`}
                  initial={{ opacity: 0, y: -6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{ duration: 0.2 }}
                  className="p-3.5 rounded-lg bg-red-950/70 border border-red-500/60 text-red-100 text-xs flex items-start gap-2"
                >
                  <AlertCircle className="w-4 h-4 shrink-0 text-red-300 mt-0.5" />
                  <span>{submitError}</span>
                </motion.div>
              )}
            </AnimatePresence>

            <form
              ref={formRef}
              autoComplete="off"
              onSubmit={(e) => e.preventDefault()}
              className="space-y-4"
            >
              {/* 1. Select assigned shift */}
              <div>
                <label
                  htmlFor="portal-shift-select"
                  className="block text-xs font-medium text-[#D5E9E8] mb-1.5"
                >
                  1. Assigned Shift
                </label>
                <select
                  id="portal-shift-select"
                  value={shiftId}
                  onFocus={onActivate}
                  onChange={(e) => {
                    setShiftId(e.target.value);
                    setSubmitError(null);
                  }}
                  className="w-full px-3.5 py-2.5 text-sm rounded-lg bg-[#124542] border border-[#276B67] text-white focus:outline-none focus:border-[#FFD400]"
                >
                  <option value="">
                    {portalContext.shifts.length === 0
                      ? "No active shifts configured"
                      : "Select your shift..."}
                  </option>
                  {portalContext.shifts.map((shift) => (
                    <option key={shift.id} value={shift.id}>
                      {shift.name} ({shift.start_time} - {shift.end_time}
                      {shift.crosses_midnight ? " +1d" : ""})
                    </option>
                  ))}
                </select>
              </div>

              {/* 2. Enter Employee ID */}
              <div>
                <label
                  htmlFor="portal-employee-id"
                  className="block text-xs font-medium text-[#D5E9E8] mb-1.5"
                >
                  2. Employee ID
                </label>
                <input
                  id="portal-employee-id"
                  name="kiosk_employee_code"
                  type="text"
                  autoComplete="one-time-code"
                  data-1p-ignore="true"
                  data-lpignore="true"
                  data-bwignore="true"
                  data-form-type="other"
                  value={employeeCode}
                  onFocus={onActivate}
                  onChange={(e) => {
                    setEmployeeCode(e.target.value);
                    setSubmitError(null);
                  }}
                  placeholder="e.g. EMP-101"
                  className="w-full px-3.5 py-2.5 text-sm rounded-lg bg-[#124542] border border-[#276B67] text-white placeholder-[#7DA8A5] focus:outline-none focus:border-[#FFD400]"
                />
              </div>

              {/* 3. Enter Password */}
              <div>
                <label
                  htmlFor="portal-employee-password"
                  className="block text-xs font-medium text-[#D5E9E8] mb-1.5"
                >
                  3. Password
                </label>
                <div className="relative">
                  <KeyRound className="w-4 h-4 text-[#8AB7B4] absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    id="portal-employee-password"
                    name="kiosk_attendance_secret"
                    type={showPassword ? "text" : "password"}
                    autoComplete="new-password"
                    data-1p-ignore="true"
                    data-lpignore="true"
                    data-bwignore="true"
                    data-form-type="other"
                    value={password}
                    onFocus={onActivate}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      setSubmitError(null);
                    }}
                    placeholder="Enter your attendance password"
                    className="w-full pl-9 pr-10 py-2.5 text-sm rounded-lg bg-[#124542] border border-[#276B67] text-white placeholder-[#7DA8A5] focus:outline-none focus:border-[#FFD400]"
                  />
                  <button
                    type="button"
                    aria-label={showPassword ? "Hide password" : "Show password"}
                    onClick={() => setShowPassword((prev) => !prev)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-[#9FC5C3] hover:text-white"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {/* 4. Choose Check In or Check Out */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                <button
                  type="button"
                  disabled={submittingAction !== null || portalContext.shifts.length === 0}
                  onClick={() => handlePunch("check_in")}
                  className="inline-flex items-center justify-center gap-2 py-3 px-4 rounded-lg bg-[#FFD400] text-[#0E3A38] font-semibold text-sm hover:bg-[#E6BF00] disabled:opacity-60 transition-colors cursor-pointer"
                >
                  <LogIn className="w-4 h-4" />
                  <span>{submittingAction === "check_in" ? "Recording..." : "Check In"}</span>
                </button>

                <button
                  type="button"
                  disabled={submittingAction !== null || portalContext.shifts.length === 0}
                  onClick={() => handlePunch("check_out")}
                  className="inline-flex items-center justify-center gap-2 py-3 px-4 rounded-lg bg-[#165250] text-white font-semibold text-sm border border-[#2D7A76] hover:bg-[#1C6461] disabled:opacity-60 transition-colors cursor-pointer"
                >
                  <LogOut className="w-4 h-4 text-[#FFD400]" />
                  <span>{submittingAction === "check_out" ? "Recording..." : "Check Out"}</span>
                </button>
              </div>
            </form>
          </div>
        )}
      </div>
    </div>
  );
});
