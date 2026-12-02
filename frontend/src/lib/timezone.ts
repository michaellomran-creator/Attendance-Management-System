export const DEFAULT_ORGANIZATION_TIMEZONE = "Africa/Addis_Ababa";

/**
 * Resolve an IANA timezone string safely without throwing on invalid legacy zones.
 * Missing/blank values default to Africa/Addis_Ababa; invalid non-empty zones fall back to UTC
 * to match backend _org_zone behavior.
 */
export function resolveSafeTimezone(timeZone?: string | null): string {
  const cleaned = timeZone?.trim();
  const candidate = cleaned || DEFAULT_ORGANIZATION_TIMEZONE;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: candidate });
    return candidate;
  } catch {
    return "UTC";
  }
}

function parseTimestamp(isoTimestamp: string): Date | null {
  const trimmed = isoTimestamp.trim();
  if (!trimmed) return null;
  const hasOffset = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed);
  const normalized =
    hasOffset || !trimmed.includes("T") ? trimmed : `${trimmed}Z`;
  const parsed = new Date(normalized);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export function formatTimeInTimezone(
  isoTimestamp?: string | null,
  timeZone?: string | null,
  fallback = "—"
): string {
  if (!isoTimestamp) return fallback;
  const parsed = parseTimestamp(isoTimestamp);
  if (!parsed) return String(isoTimestamp);
  const safeTz = resolveSafeTimezone(timeZone);
  return new Intl.DateTimeFormat("en-US", {
    timeZone: safeTz,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).format(parsed);
}

export function formatDateTimeInTimezone(
  isoTimestamp?: string | null,
  timeZone?: string | null,
  fallback = "—"
): string {
  if (!isoTimestamp) return fallback;
  const parsed = parseTimestamp(isoTimestamp);
  if (!parsed) return String(isoTimestamp);
  const safeTz = resolveSafeTimezone(timeZone);
  return new Intl.DateTimeFormat("en-US", {
    timeZone: safeTz,
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).format(parsed);
}

export function getCalendarPartsInTimezone(
  timeZone?: string | null,
  now: Date = new Date()
): { date: string; year: number; month: number } {
  const safeTz = resolveSafeTimezone(timeZone);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: safeTz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);

  const yearStr = parts.find((p) => p.type === "year")?.value ?? "2026";
  const monthStr = parts.find((p) => p.type === "month")?.value ?? "01";
  const dayStr = parts.find((p) => p.type === "day")?.value ?? "01";

  return {
    date: `${yearStr}-${monthStr}-${dayStr}`,
    year: Number(yearStr),
    month: Number(monthStr),
  };
}

export type LocalInputErrorReason =
  | "invalid_format"
  | "invalid_calendar_date"
  | "invalid_time"
  | "nonexistent_dst_time";

export interface LocalDateTimeResolution {
  utcIso: string | null;
  errorReason: LocalInputErrorReason | null;
  errorMessage: string | null;
  /**
   * True during a DST fall-back overlap where the local wall time occurs twice.
   * Deterministic policy: always selects the earliest UTC instant (first occurrence, fold=0).
   */
  isAmbiguousDst: boolean;
  resolvedOffsetLabel: string | null;
}

/**
 * Resolve an organization-local YYYY-MM-DD + HH:MM[:SS] input into a UTC ISO string
 * using the organization's configured IANA timezone rather than the browser's timezone.
 *
 * Validation & DST policy:
 * - Invalid calendar dates (e.g. Feb 31) and out-of-range times are rejected with null.
 * - Nonexistent local wall times in a DST spring-forward gap are rejected with null.
 * - Ambiguous repeated local times during a DST fall-back overlap deterministically select
 *   the first (earliest UTC) occurrence (matching Python ZoneInfo fold=0) and set isAmbiguousDst=true.
 */
export function resolveLocalInputToUtc(
  dateStr: string,
  timeStr: string,
  timeZone?: string | null
): LocalDateTimeResolution {
  const safeTz = resolveSafeTimezone(timeZone);
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  const timeMatch = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(timeStr.trim());
  if (!dateMatch || !timeMatch) {
    return {
      utcIso: null,
      errorReason: "invalid_format",
      errorMessage: "Please enter a valid YYYY-MM-DD date and HH:MM time.",
      isAmbiguousDst: false,
      resolvedOffsetLabel: null,
    };
  }

  const year = Number(dateMatch[1]);
  const month = Number(dateMatch[2]);
  const day = Number(dateMatch[3]);
  const hour = Number(timeMatch[1]);
  const minute = Number(timeMatch[2]);
  const second = Number(timeMatch[3] ?? "0");

  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return {
      utcIso: null,
      errorReason: "invalid_calendar_date",
      errorMessage: `Invalid calendar date: ${dateStr.trim()} does not exist.`,
      isAmbiguousDst: false,
      resolvedOffsetLabel: null,
    };
  }

  const dateCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    Number.isNaN(dateCheck.getTime()) ||
    dateCheck.getUTCFullYear() !== year ||
    dateCheck.getUTCMonth() !== month - 1 ||
    dateCheck.getUTCDate() !== day
  ) {
    return {
      utcIso: null,
      errorReason: "invalid_calendar_date",
      errorMessage: `Invalid calendar date: ${dateStr.trim()} does not exist.`,
      isAmbiguousDst: false,
      resolvedOffsetLabel: null,
    };
  }

  if (hour > 23 || minute > 59 || second > 59) {
    return {
      utcIso: null,
      errorReason: "invalid_time",
      errorMessage: `Invalid time of day: ${timeStr.trim()}.`,
      isAmbiguousDst: false,
      resolvedOffsetLabel: null,
    };
  }

  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: safeTz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });

  const extractWallAsUtcMs = (utcMs: number): number => {
    const parts = formatter.formatToParts(new Date(utcMs));
    const val = (type: string) =>
      Number(parts.find((p) => p.type === type)?.value ?? "0");
    return Date.UTC(
      val("year"),
      val("month") - 1,
      val("day"),
      val("hour"),
      val("minute"),
      val("second")
    );
  };

  const targetAsUtcMs = Date.UTC(year, month - 1, day, hour, minute, second);
  let candidateMs = targetAsUtcMs;
  for (let i = 0; i < 4; i += 1) {
    candidateMs += targetAsUtcMs - extractWallAsUtcMs(candidateMs);
  }

  const probeOffsetsMs = [
    0,
    -7200_000,
    -5400_000,
    -3600_000,
    -1800_000,
    1800_000,
    3600_000,
    5400_000,
    7200_000,
  ];
  const matches = new Set<number>();
  for (const delta of probeOffsetsMs) {
    const probe = candidateMs + delta;
    if (extractWallAsUtcMs(probe) === targetAsUtcMs) {
      matches.add(probe);
    }
  }

  if (matches.size === 0) {
    return {
      utcIso: null,
      errorReason: "nonexistent_dst_time",
      errorMessage: `Time ${timeStr.trim()} on ${dateStr.trim()} does not exist in ${safeTz} due to a daylight-saving spring-forward transition.`,
      isAmbiguousDst: false,
      resolvedOffsetLabel: null,
    };
  }

  const sortedMatches = Array.from(matches).sort((a, b) => a - b);
  const chosenUtcMs = sortedMatches[0];
  const offsetParts = new Intl.DateTimeFormat("en-US", {
    timeZone: safeTz,
    timeZoneName: "shortOffset",
  }).formatToParts(new Date(chosenUtcMs));
  const resolvedOffsetLabel =
    offsetParts.find((p) => p.type === "timeZoneName")?.value ?? null;

  return {
    utcIso: new Date(chosenUtcMs).toISOString(),
    errorReason: null,
    errorMessage: null,
    isAmbiguousDst: sortedMatches.length > 1,
    resolvedOffsetLabel,
  };
}

/**
 * Convert an organization-local YYYY-MM-DD + HH:MM[:SS] input into a UTC ISO string
 * using the organization's configured IANA timezone rather than the browser's timezone.
 * Returns null for invalid dates, invalid times, or nonexistent DST spring-forward times.
 * Ambiguous DST fall-back times deterministically select the first occurrence (earliest UTC).
 */
export function localInputToUtcIso(
  dateStr: string,
  timeStr: string,
  timeZone?: string | null
): string | null {
  return resolveLocalInputToUtc(dateStr, timeStr, timeZone).utcIso;
}

export const PORTAL_FALLBACK_HEADING = "Employee Attendance Terminal";

/**
 * Resolve the authenticated portal heading from the organization name,
 * falling back to a neutral title when unavailable or blank.
 */
export function resolvePortalOrganizationHeading(
  organizationName?: string | null
): string {
  const cleaned = organizationName?.trim();
  return cleaned || PORTAL_FALLBACK_HEADING;
}

/**
 * Compute initial client-to-server clock offset (serverMs - clientMs) from an ISO UTC
 * timestamp returned when portal context loads. Returns 0 when absent or unparseable.
 */
export function computeServerTimeOffsetMs(
  serverTimeUtc?: string | null,
  clientNowMs: number = Date.now()
): number {
  if (!serverTimeUtc || !Number.isFinite(clientNowMs)) return 0;
  const parsed = parseTimestamp(serverTimeUtc);
  if (!parsed) return 0;
  return parsed.getTime() - clientNowMs;
}

/**
 * Format an instant for the employee portal live clock in the organization's
 * configured IANA timezone, isolated from the browser's local timezone.
 */
export function formatPortalClockParts(
  now: Date,
  timeZone?: string | null
): { time: string; date: string; timeZone: string } {
  const safeTz = resolveSafeTimezone(timeZone);
  const time = new Intl.DateTimeFormat("en-US", {
    timeZone: safeTz,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).format(now);
  const date = new Intl.DateTimeFormat("en-US", {
    timeZone: safeTz,
    weekday: "short",
    year: "numeric",
    month: "short",
    day: "numeric",
  }).format(now);
  return { time, date, timeZone: safeTz };
}
