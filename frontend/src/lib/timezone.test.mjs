import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  PORTAL_FALLBACK_HEADING,
  computeServerTimeOffsetMs,
  formatPortalClockParts,
  formatTimeInTimezone,
  localInputToUtcIso,
  resolveLocalInputToUtc,
  resolvePortalOrganizationHeading,
} from "./timezone.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const tzModulePath = path.join(__dirname, "timezone.ts");

test("valid date/time in Africa/Addis_Ababa converts cleanly to UTC", () => {
  const iso = localInputToUtcIso("2026-05-18", "17:00", "Africa/Addis_Ababa");
  assert.equal(iso, "2026-05-18T14:00:00.000Z");

  const midnight = localInputToUtcIso("2026-05-18", "00:00", "Africa/Addis_Ababa");
  assert.equal(midnight, "2026-05-17T21:00:00.000Z");

  const res = resolveLocalInputToUtc("2026-05-18", "17:00", "Africa/Addis_Ababa");
  assert.equal(res.isAmbiguousDst, false);
  assert.equal(res.errorReason, null);
  assert.equal(formatTimeInTimezone(iso, "Africa/Addis_Ababa"), "05:00:00 PM");
});

test("conversion depends solely on organization timezone across differing browser timezones", () => {
  const runInBrowserTz = (browserTz, orgTz, d, t) => {
    const out = execFileSync(
      process.execPath,
      [
        "--experimental-strip-types",
        "--input-type=module",
        "-e",
        `import { localInputToUtcIso } from ${JSON.stringify(
          "file://" + tzModulePath.replace(/\\/g, "/")
        )}; console.log(JSON.stringify(localInputToUtcIso(${JSON.stringify(
          d
        )}, ${JSON.stringify(t)}, ${JSON.stringify(orgTz)})));`,
      ],
      { env: { ...process.env, TZ: browserTz }, encoding: "utf8" }
    );
    return JSON.parse(out.trim());
  };

  assert.equal(
    runInBrowserTz("America/Los_Angeles", "Africa/Addis_Ababa", "2026-05-18", "17:00"),
    "2026-05-18T14:00:00.000Z"
  );
  assert.equal(
    runInBrowserTz("Asia/Tokyo", "Africa/Addis_Ababa", "2026-05-18", "17:00"),
    "2026-05-18T14:00:00.000Z"
  );
  assert.equal(
    runInBrowserTz("Africa/Addis_Ababa", "America/New_York", "2026-07-15", "09:30"),
    "2026-07-15T13:30:00.000Z"
  );
});

test("valid times immediately before and after DST transitions convert accurately", () => {
  // America/New_York spring forward: 2026-03-08 02:00 EST -> 03:00 EDT
  assert.equal(
    localInputToUtcIso("2026-03-08", "01:30", "America/New_York"),
    "2026-03-08T06:30:00.000Z"
  );
  assert.equal(
    localInputToUtcIso("2026-03-08", "03:30", "America/New_York"),
    "2026-03-08T07:30:00.000Z"
  );

  // America/New_York fall back: 2026-11-01 02:00 EDT -> 01:00 EST
  assert.equal(
    localInputToUtcIso("2026-11-01", "00:30", "America/New_York"),
    "2026-11-01T04:30:00.000Z"
  );
  assert.equal(
    localInputToUtcIso("2026-11-01", "02:30", "America/New_York"),
    "2026-11-01T07:30:00.000Z"
  );
});

test("nonexistent spring-forward DST wall time is rejected instead of shifted forward", () => {
  const res = resolveLocalInputToUtc("2026-03-08", "02:30", "America/New_York");
  assert.equal(res.utcIso, null);
  assert.equal(res.errorReason, "nonexistent_dst_time");
  assert.match(res.errorMessage ?? "", /does not exist in America\/New_York/i);
  assert.equal(localInputToUtcIso("2026-03-08", "02:30", "America/New_York"), null);

  // Europe/London spring forward: 2026-03-29 01:00 GMT -> 02:00 BST
  const londonGap = resolveLocalInputToUtc("2026-03-29", "01:30", "Europe/London");
  assert.equal(londonGap.utcIso, null);
  assert.equal(londonGap.errorReason, "nonexistent_dst_time");
});

test("invalid calendar dates are rejected rather than overflowing into the next month", () => {
  for (const badDate of ["2026-02-31", "2026-02-29", "2026-04-31", "2026-13-01", "2026-00-10"]) {
    const res = resolveLocalInputToUtc(badDate, "17:00", "Africa/Addis_Ababa");
    assert.equal(res.utcIso, null, `expected null for ${badDate}`);
    assert.equal(res.errorReason, "invalid_calendar_date");
    assert.match(res.errorMessage ?? "", /Invalid calendar date/i);
  }

  // Valid leap day is still accepted
  assert.equal(
    localInputToUtcIso("2024-02-29", "17:00", "Africa/Addis_Ababa"),
    "2024-02-29T14:00:00.000Z"
  );
});

test("ambiguous fall-back repeated local times follow deterministic fold=0 (earliest UTC) policy", () => {
  // America/New_York 2026-11-01 01:30 happens at 05:30Z (EDT, GMT-4) and 06:30Z (EST, GMT-5)
  const nyFallBack = resolveLocalInputToUtc("2026-11-01", "01:30", "America/New_York");
  assert.equal(nyFallBack.utcIso, "2026-11-01T05:30:00.000Z");
  assert.equal(nyFallBack.isAmbiguousDst, true);
  assert.equal(nyFallBack.errorReason, null);
  assert.equal(nyFallBack.resolvedOffsetLabel, "GMT-4");

  // Europe/London 2026-10-25 01:30 happens at 00:30Z (BST, GMT+1) and 01:30Z (GMT, GMT)
  const londonFallBack = resolveLocalInputToUtc("2026-10-25", "01:30", "Europe/London");
  assert.equal(londonFallBack.utcIso, "2026-10-25T00:30:00.000Z");
  assert.equal(londonFallBack.isAmbiguousDst, true);
  assert.equal(londonFallBack.errorReason, null);
  assert.equal(londonFallBack.resolvedOffsetLabel, "GMT+1");
});

test("portal live clock formats organization timezone independently of browser TZ and handles midnight rollover", () => {
  const sampleUtc = "2026-05-18T21:05:09.000Z";
  const formatInSubprocess = (browserTz, orgTz) => {
    const out = execFileSync(
      process.execPath,
      [
        "--experimental-strip-types",
        "--input-type=module",
        "-e",
        `import { formatPortalClockParts } from ${JSON.stringify(
          "file://" + tzModulePath.replace(/\\/g, "/")
        )}; console.log(JSON.stringify(formatPortalClockParts(new Date(${JSON.stringify(
          sampleUtc
        )}), ${JSON.stringify(orgTz)})));`,
      ],
      { env: { ...process.env, TZ: browserTz }, encoding: "utf8" }
    );
    return JSON.parse(out.trim());
  };

  // In Africa/Addis_Ababa (UTC+3), 21:05:09Z on May 18 is 12:05:09 AM on Tue, May 19, 2026
  const nyBrowser = formatInSubprocess("America/New_York", "Africa/Addis_Ababa");
  const tokyoBrowser = formatInSubprocess("Asia/Tokyo", "Africa/Addis_Ababa");
  assert.deepEqual(nyBrowser, tokyoBrowser);
  assert.equal(nyBrowser.timeZone, "Africa/Addis_Ababa");
  assert.match(nyBrowser.time, /^12:05:09\sAM$/);
  assert.match(nyBrowser.date, /May 19, 2026/);

  // Same instant in UTC stays May 18, 2026 09:05:09 PM
  const utcClock = formatPortalClockParts(new Date(sampleUtc), "Invalid/Zone_Fallback");
  assert.equal(utcClock.timeZone, "UTC");
  assert.match(utcClock.time, /^09:05:09\sPM$/);
  assert.match(utcClock.date, /May 18, 2026/);

  // Missing timezone falls back cleanly to DEFAULT_ORGANIZATION_TIMEZONE (Africa/Addis_Ababa)
  const defaultTzClock = formatPortalClockParts(new Date(sampleUtc), "   ");
  assert.equal(defaultTzClock.timeZone, "Africa/Addis_Ababa");
  assert.equal(defaultTzClock.time, nyBrowser.time);
});

test("portal server time offset and organization heading fallback handle missing or blank values safely", () => {
  const offset = computeServerTimeOffsetMs(
    "2026-05-18T12:00:05.000Z",
    Date.parse("2026-05-18T12:00:00.000Z")
  );
  assert.equal(offset, 5000);
  assert.equal(computeServerTimeOffsetMs(null, 1000), 0);
  assert.equal(computeServerTimeOffsetMs("not-a-timestamp", 1000), 0);

  assert.equal(
    resolvePortalOrganizationHeading("  Grand Horizon Hotel  "),
    "Grand Horizon Hotel"
  );
  assert.equal(resolvePortalOrganizationHeading(""), PORTAL_FALLBACK_HEADING);
  assert.equal(resolvePortalOrganizationHeading("   "), PORTAL_FALLBACK_HEADING);
  assert.equal(resolvePortalOrganizationHeading(null), PORTAL_FALLBACK_HEADING);
  assert.equal(resolvePortalOrganizationHeading(undefined), PORTAL_FALLBACK_HEADING);
});
