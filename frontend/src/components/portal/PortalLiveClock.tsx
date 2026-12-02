"use client";

import React, { useEffect, useState } from "react";
import { Clock } from "lucide-react";
import {
  computeServerTimeOffsetMs,
  formatPortalClockParts,
  resolveSafeTimezone,
} from "@/lib/timezone";

interface PortalLiveClockProps {
  timeZone?: string | null;
  serverTimeUtc?: string | null;
}

/**
 * Live organization-local clock displayed under the portal timezone label.
 * Initializes asynchronously after mount to remain compatible with Next.js cacheComponents.
 */
export default function PortalLiveClock({
  timeZone,
  serverTimeUtc,
}: PortalLiveClockProps) {
  const [now, setNow] = useState<Date | null>(null);
  const resolvedTz = resolveSafeTimezone(timeZone);

  useEffect(() => {
    const offsetMs = computeServerTimeOffsetMs(serverTimeUtc, Date.now());
    const tick = () => {
      setNow(new Date(Date.now() + offsetMs));
    };

    const initialTimer = window.setTimeout(tick, 0);
    const intervalTimer = window.setInterval(tick, 1000);

    return () => {
      window.clearTimeout(initialTimer);
      window.clearInterval(intervalTimer);
    };
  }, [serverTimeUtc, resolvedTz]);

  const parts = now ? formatPortalClockParts(now, resolvedTz) : null;

  return (
    <div className="flex flex-col items-start sm:items-end text-left sm:text-right">
      <span
        data-testid="portal-organization-timezone"
        className="inline-flex items-center gap-1.5 text-xs font-medium text-[#B8D6D4]"
      >
        <Clock className="w-3.5 h-3.5 text-[#FFD400] shrink-0" />
        {resolvedTz}
      </span>
      <div
        data-testid="portal-live-clock"
        aria-live="off"
        className="mt-1 flex flex-col items-start sm:items-end"
      >
        <span
          data-testid="portal-live-clock-time"
          className="text-sm sm:text-base font-semibold tabular-nums tracking-tight text-white leading-tight"
        >
          {parts ? parts.time : "--:--:--"}
        </span>
        <span
          data-testid="portal-live-clock-date"
          className="text-[11px] text-[#B8D6D4] leading-tight mt-0.5"
        >
          {parts ? parts.date : "Loading local time..."}
        </span>
      </div>
    </div>
  );
}
