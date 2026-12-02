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
