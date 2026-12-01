"use client";

import React, { useCallback, useRef, useState, useSyncExternalStore } from "react";
import { useSearchParams } from "next/navigation";
import { MotionConfig, motion } from "motion/react";
import {
  Building2,
  Clock,
  Columns2,
  Mail,
  MapPin,
  Phone,
  ShieldCheck,
  UserCheck,
} from "lucide-react";
import { EmployeeAttendancePanel } from "@/components/portal/EmployeeAttendancePanel";
import { AdminSignInPanel } from "@/components/portal/AdminSignInPanel";

type ActivePortal = "employee" | "admin" | null;

const DESKTOP_MEDIA_QUERY = "(min-width: 1024px)";

function subscribeDesktopMedia(callback: () => void): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }
  const mq = window.matchMedia(DESKTOP_MEDIA_QUERY);
  mq.addEventListener("change", callback);
  return () => mq.removeEventListener("change", callback);
}

function getDesktopSnapshot(): boolean {
  if (typeof window === "undefined") return false;
  return window.matchMedia(DESKTOP_MEDIA_QUERY).matches;
}

function getServerDesktopSnapshot(): boolean {
  return false;
}

interface DualPortalHomeProps {
  initialOrgSlug: string;
  initialTerminalToken?: string;
}

export function DualPortalFromSearchParams() {
  const searchParams = useSearchParams();
  const orgSlug = searchParams.get("org") ?? "";
  const terminalToken =
    searchParams.get("terminal_token") ?? searchParams.get("token") ?? "";
  return (
    <DualPortalHome
      key={`${orgSlug || "default"}:${terminalToken ? "tok" : "notok"}`}
      initialOrgSlug={orgSlug}
      initialTerminalToken={terminalToken}
    />
  );
}

export function DualPortalHome({
  initialOrgSlug,
  initialTerminalToken = "",
}: DualPortalHomeProps) {
  const [activePortal, setActivePortal] = useState<ActivePortal>(null);
  const [hasInteracted, setHasInteracted] = useState(false);
  const employeeSectionRef = useRef<HTMLElement | null>(null);
  const adminSectionRef = useRef<HTMLElement | null>(null);
  const isDesktop = useSyncExternalStore(
    subscribeDesktopMedia,
    getDesktopSnapshot,
    getServerDesktopSnapshot
  );

  const activatePortal = useCallback((target: ActivePortal) => {
    setHasInteracted(true);
    setActivePortal((prev) => (prev === target ? prev : target));
  }, []);

  const activateEmployee = useCallback(
    () => activatePortal("employee"),
    [activatePortal]
  );
  const activateAdmin = useCallback(
    () => activatePortal("admin"),
    [activatePortal]
  );
  const resetSplit = useCallback(
    () => activatePortal(null),
    [activatePortal]
  );

  const selectPortalFromHeader = useCallback(
    (target: "employee" | "admin") => {
      activatePortal(target);
      if (!isDesktop) {
        const node =
          target === "employee" ? employeeSectionRef.current : adminSectionRef.current;
        node?.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    },
    [activatePortal, isDesktop]
  );

  const leftBasis =
    activePortal === "employee"
      ? "80%"
      : activePortal === "admin"
        ? "20%"
        : "50%";
  const rightBasis =
    activePortal === "admin"
      ? "80%"
      : activePortal === "employee"
        ? "20%"
        : "50%";

  const transition = hasInteracted
    ? {
        duration: 0.32,
        ease: [0.22, 1, 0.36, 1] as const,
      }
    : { duration: 0 };

  return (
    <MotionConfig reducedMotion="user">
      <div className="min-h-screen flex flex-col bg-[#F4F1EA] text-[#132425]">
        {/* Header */}
        <header className="bg-[#0E3A38] text-white border-b border-[#1D5956]">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-8 h-8 rounded-md bg-[#FFD400] text-[#0E3A38] font-bold flex items-center justify-center shrink-0">
                N
              </div>
              <div className="min-w-0">
                <span className="font-semibold tracking-tight text-sm sm:text-base">
                  NORAM Attendance
                </span>
                <span className="hidden md:inline text-xs text-[#A9CECB] ml-2">
                  by NORAM DIGITAL SOLUTIONS
                </span>
              </div>
            </div>

            <div className="flex items-center gap-2">
              {isDesktop && activePortal !== null && (
                <button
                  type="button"
                  onClick={resetSplit}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium bg-[#165250] text-[#E6F1F0] border border-[#276B67] hover:bg-[#1D6764] transition-colors cursor-pointer"
                >
                  <Columns2 className="w-3.5 h-3.5 text-[#FFD400]" />
                  <span>50/50 View</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => selectPortalFromHeader("employee")}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                  activePortal === "employee"
                    ? "bg-[#FFD400] text-[#0E3A38]"
                    : "text-[#D7EAE8] hover:bg-[#165250]"
                }`}
              >
                <UserCheck className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Employee Portal</span>
                <span className="sm:hidden">Employee</span>
              </button>

              <button
                type="button"
                onClick={() => selectPortalFromHeader("admin")}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                  activePortal === "admin"
                    ? "bg-[#FFD400] text-[#0E3A38]"
                    : "bg-[#165250] text-white border border-[#276B67] hover:bg-[#1D6764]"
                }`}
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Admin Sign-In</span>
                <span className="sm:hidden">Admin</span>
              </button>
            </div>
          </div>
        </header>

        {/* Dual-Portal Split Stage */}
        <main className="flex-1 flex flex-col">
          <div className="w-full flex flex-col lg:flex-row lg:min-h-[620px] border-b border-[#D5CDBD] overflow-hidden">
            {/* Left Panel — Employee Attendance */}
            <motion.section
              ref={employeeSectionRef}
              aria-label="Employee Attendance Portal"
              initial={false}
              animate={
                isDesktop
                  ? { flexBasis: leftBasis }
                  : { flexBasis: "100%" }
              }
              transition={transition}
              style={{
                willChange: isDesktop && hasInteracted ? "flex-basis" : "auto",
              }}
              className="w-full lg:w-auto lg:min-w-0 lg:shrink-0 lg:grow-0 overflow-hidden"
            >
              <EmployeeAttendancePanel
                initialOrgSlug={initialOrgSlug}
                initialTerminalToken={initialTerminalToken}
                isExpanded={activePortal === "employee"}
                isCompressed={isDesktop && activePortal === "admin"}
                onActivate={activateEmployee}
              />
            </motion.section>

            {/* Right Panel — Administrator Sign-In */}
            <motion.section
              ref={adminSectionRef}
              aria-label="Administrator Sign-In"
              initial={false}
              animate={
                isDesktop
                  ? { flexBasis: rightBasis }
                  : { flexBasis: "100%" }
              }
              transition={transition}
              style={{
                willChange: isDesktop && hasInteracted ? "flex-basis" : "auto",
              }}
              className="w-full lg:w-auto lg:min-w-0 lg:shrink-0 lg:grow-0 overflow-hidden border-t lg:border-t-0 lg:border-l border-[#D5CDBD]"
            >
              <AdminSignInPanel
                isExpanded={activePortal === "admin"}
                isCompressed={isDesktop && activePortal === "employee"}
                onActivate={activateAdmin}
              />
            </motion.section>
          </div>

          {/* Below-the-fold Platform Overview */}
          <section className="max-w-7xl mx-auto w-full px-4 sm:px-6 py-12">
            <div className="grid md:grid-cols-3 gap-6">
              <div className="bg-white p-6 rounded-xl border border-[#D5CDBD]">
                <div className="w-10 h-10 rounded-lg bg-[#0E3A38] text-[#FFD400] flex items-center justify-center mb-4">
                  <UserCheck className="w-5 h-5" />
                </div>
                <h3 className="text-base font-semibold text-[#0E3A38] mb-2">
                  Shift-Verified Staff Check-In
                </h3>
                <p className="text-sm text-[#546A6B] leading-relaxed">
                  Employees open their organization attendance URL, choose their assigned shift,
                  and check in or out with their Employee ID and password.
                </p>
              </div>

              <div className="bg-white p-6 rounded-xl border border-[#D5CDBD]">
                <div className="w-10 h-10 rounded-lg bg-[#0E3A38] text-[#FFD400] flex items-center justify-center mb-4">
                  <Clock className="w-5 h-5" />
                </div>
                <h3 className="text-base font-semibold text-[#0E3A38] mb-2">
                  Shift & Timezone Accuracy
                </h3>
                <p className="text-sm text-[#546A6B] leading-relaxed">
                  Attendance timestamps, overnight shift windows, and worked-hour summaries are
                  calculated on the server using each organization&apos;s timezone.
                </p>
              </div>

              <div className="bg-white p-6 rounded-xl border border-[#D5CDBD]">
                <div className="w-10 h-10 rounded-lg bg-[#0E3A38] text-[#FFD400] flex items-center justify-center mb-4">
                  <Building2 className="w-5 h-5" />
                </div>
                <h3 className="text-base font-semibold text-[#0E3A38] mb-2">
                  Strict Organization Isolation
                </h3>
                <p className="text-sm text-[#546A6B] leading-relaxed">
                  Every tenant operates independently with isolated employees, shift schedules,
                  role-based administration, and audit-logged approvals.
                </p>
              </div>
            </div>
          </section>
        </main>

        {/* Footer — NORAM DIGITAL SOLUTIONS */}
        <footer className="bg-[#0E3A38] text-[#C3DCDA] border-t border-[#1D5956]">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 py-8 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 text-xs">
            <div>
              <div className="font-semibold text-white text-sm">NORAM DIGITAL SOLUTIONS</div>
              <div className="text-[#9FC5C3] mt-0.5">
                Multi-Organization Workforce Attendance Platform
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-[#C3DCDA]">
              <a
                href="mailto:noramdigitalsolutions@gmail.com"
                className="inline-flex items-center gap-1.5 hover:text-white transition-colors"
              >
                <Mail className="w-3.5 h-3.5 text-[#FFD400]" />
                <span>noramdigitalsolutions@gmail.com</span>
              </a>
              <a
                href="tel:+251955915370"
                className="inline-flex items-center gap-1.5 hover:text-white transition-colors"
              >
                <Phone className="w-3.5 h-3.5 text-[#FFD400]" />
                <span>+251 95 591 5370</span>
              </a>
              <a
                href="tel:+251963045071"
                className="inline-flex items-center gap-1.5 hover:text-white transition-colors"
              >
                <Phone className="w-3.5 h-3.5 text-[#FFD400]" />
                <span>+251 96 304 5071</span>
              </a>
              <span className="inline-flex items-center gap-1.5">
                <MapPin className="w-3.5 h-3.5 text-[#FFD400]" />
                <span>Bahir Dar, Ethiopia</span>
              </span>
            </div>
          </div>
        </footer>
      </div>
    </MotionConfig>
  );
}
