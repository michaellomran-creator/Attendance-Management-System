import { expect, test } from "@playwright/test";

const PLATFORM_EMAIL = "e2e-platform@noram.example.com";
const PLATFORM_PASS = "E2ePlatform!2026";
const API_BASE = "http://127.0.0.1:8010/api/v1";

test.describe.serial("NORAM Attendance End-to-End Suite", () => {
  test("Dual-portal homepage 50/50 -> 80/20 layout, mobile responsiveness, and unregistered device block", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/");

    const employeeSection = page.getByRole("region", {
      name: "Employee Attendance Portal",
    });
    const adminSection = page.getByRole("region", {
      name: "Administrator Sign-In",
    });
    await expect(employeeSection).toBeVisible();
    await expect(adminSection).toBeVisible();

    // Default 50/50 split
    const initialEmpBox = await employeeSection.boundingBox();
    const initialAdminBox = await adminSection.boundingBox();
    expect(initialEmpBox).not.toBeNull();
    expect(initialAdminBox).not.toBeNull();
    expect(Math.abs(initialEmpBox!.width - initialAdminBox!.width)).toBeLessThan(20);

    // Unregistered browser/device cannot see shifts or submit attendance
    await expect(
      page.getByText("Authorized Workstation Attendance")
    ).toBeVisible();
    await expect(page.locator("#portal-shift-select")).toHaveCount(0);

    // Expanding Admin panel shows ~80% / ~20% while keeping Employee panel visible
    await page.getByLabel("Email address").click();
    await page.waitForTimeout(420);
    const expandedAdminBox = await adminSection.boundingBox();
    const compressedEmpBox = await employeeSection.boundingBox();
    expect(expandedAdminBox!.width).toBeGreaterThan(compressedEmpBox!.width * 3);
    await expect(page.getByText("Open Portal")).toBeVisible();

    // Switching directly from compressed Employee card to expanded Employee portal works smoothly
    await page.getByText("Open Portal").click();
    await page.waitForTimeout(420);
    const expandedEmpBox = await employeeSection.boundingBox();
    const compressedAdminBox = await adminSection.boundingBox();
    expect(expandedEmpBox!.width).toBeGreaterThan(compressedAdminBox!.width * 3);

    // Reset back to 50/50
    await page.getByRole("button", { name: "50/50 View" }).click();
    await page.waitForTimeout(420);
    const resetEmpBox = await employeeSection.boundingBox();
    const resetAdminBox = await adminSection.boundingBox();
    expect(Math.abs(resetEmpBox!.width - resetAdminBox!.width)).toBeLessThan(20);

    // Mobile responsive layout has zero horizontal overflow
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(200);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth
    );
    expect(overflow).toBe(false);
    await expect(employeeSection).toBeVisible();
    await expect(adminSection).toBeVisible();

    // Navigating to obsolete /login redirects directly to the dual-portal homepage /
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/login");
    await expect(page).toHaveURL(/\/$/);
    await expect(employeeSection).toBeVisible();
    await expect(adminSection).toBeVisible();
  });

  test("Platform Admin onboarding, search/edit, maintenance mode, and Org Admin + terminal attendance lifecycle", async ({
    page,
    request,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/");

    // 1. Platform Admin logs in through unified right panel on /
    await page.getByLabel("Email address").fill(PLATFORM_EMAIL);
    await page.getByLabel("Password", { exact: true }).fill(PLATFORM_PASS);
    await page.getByRole("button", { name: "Sign In", exact: true }).click();
    await expect(page).toHaveURL(/\/platform/);
    await expect(
      page.getByRole("heading", { name: "Platform Owner Console" })
    ).toBeVisible();

    // 2. Onboard Organization A (Grand Horizon Hotel) and Organization B (Beta Clinic)
    await page.getByRole("button", { name: "Onboard Organization" }).click();
    await page.getByPlaceholder("Organization Name").fill("Grand Horizon Hotel");
    await page.getByPlaceholder("Contact Person").fill("Sara Tesfaye");
    await page.getByPlaceholder("Business Email").fill("info@grandhorizon.example.com");
    await page.getByPlaceholder("Phone Number").fill("+251911220001");
    await page.getByPlaceholder("Initial Admin Full Name").fill("Horizon Admin");
    await page.getByPlaceholder("Initial Admin Email").fill("admin@horizon.example.com");
    await page.getByPlaceholder("Initial Admin Password").fill("HorizonAdmin!2026");
    await page.getByRole("button", { name: "Create Organization & Admin" }).click();
    await expect(page.getByText("Grand Horizon Hotel").first()).toBeVisible();

    await page.getByRole("button", { name: "Onboard Organization" }).click();
    await page.getByPlaceholder("Organization Name").fill("Beta Care Clinic");
    await page.getByPlaceholder("Contact Person").fill("Dawit Bekele");
    await page.getByPlaceholder("Business Email").fill("info@betaclinic.example.com");
    await page.getByPlaceholder("Phone Number").fill("+251911220002");
    await page.getByPlaceholder("Initial Admin Full Name").fill("Beta Admin");
    await page.getByPlaceholder("Initial Admin Email").fill("admin@betaclinic.example.com");
    await page.getByPlaceholder("Initial Admin Password").fill("BetaAdmin!2026");
    await page.getByRole("button", { name: "Create Organization & Admin" }).click();
    await expect(page.getByText("Beta Care Clinic").first()).toBeVisible();

    // Search & Edit Organization A via modal
    await page.getByPlaceholder("Search name, slug, email...").fill("grand-horizon");
    await expect(page.locator("table").getByText("Beta Care Clinic")).toHaveCount(0);
    await expect(page.locator("table").getByText("Grand Horizon Hotel")).toBeVisible();
    await page
      .locator("tr", { hasText: "grand-horizon-hotel" })
      .getByRole("button", { name: "Edit" })
      .click();
    await expect(page.getByText("Organization Details & Edit")).toBeVisible();
    await page.getByRole("button", { name: "Save Changes" }).click();
    await expect(page.getByText("Updated 'Grand Horizon Hotel'.")).toBeVisible();

    // Verify Maintenance Mode blocks org login while preserving Platform Admin access
    await page.getByRole("button", { name: "Platform Settings" }).click();
    await page.getByLabel("Maintenance Mode Enabled").check();
    await page.getByRole("button", { name: "Save Platform Settings" }).click();
    await expect(page.getByText("Platform settings updated.")).toBeVisible();

    const blockedOrgLogin = await request.post(`${API_BASE}/auth/login`, {
      data: { email: "admin@horizon.example.com", password: "HorizonAdmin!2026" },
    });
    expect(blockedOrgLogin.status()).toBe(503);

    // Platform Admin disables maintenance mode
    await page.getByLabel("Maintenance Mode Enabled").uncheck();
    await page.getByRole("button", { name: "Save Platform Settings" }).click();
    await expect(page.getByText("Platform settings updated.")).toBeVisible();

    // Register a Beta Clinic terminal via API to test cross-org terminal rejection later
    const betaLogin = await request.post(`${API_BASE}/auth/login`, {
      data: { email: "admin@betaclinic.example.com", password: "BetaAdmin!2026" },
    });
    expect(betaLogin.status()).toBe(200);
    const betaToken = (await betaLogin.json()).access_token as string;
    const betaTermRes = await request.post(`${API_BASE}/terminals`, {
      headers: { Authorization: `Bearer ${betaToken}` },
      data: { name: "Beta Front Desk", device_identifier: "BETA-PC-1" },
    });
    expect(betaTermRes.status()).toBe(201);
    const betaTerminalToken = (await betaTermRes.json()).terminal_token as string;

    // Sign out of Platform Admin and verify refresh token was revoked
    const platformRefresh = await page.evaluate(() =>
      localStorage.getItem("noram_refresh_token")
    );
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(
      page.getByRole("region", { name: "Administrator Sign-In" })
    ).toBeVisible();
    if (platformRefresh) {
      const revokedRefresh = await request.post(`${API_BASE}/auth/refresh`, {
        data: { refresh_token: platformRefresh },
      });
      expect(revokedRefresh.status()).toBe(401);
    }

    // 3. Sign in as Horizon Organization Admin via /
    await page.goto("/");
    await page.getByLabel("Email address").fill("admin@horizon.example.com");
    await page.getByLabel("Password", { exact: true }).fill("HorizonAdmin!2026");
    await page.getByRole("button", { name: "Sign In", exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard/);

    // Verify Org Admin is rejected from Platform endpoints (isolation)
    const horizonToken = await page.evaluate(() =>
      localStorage.getItem("noram_access_token")
    );
    const forbiddenPlatform = await request.get(`${API_BASE}/platform/organizations`, {
      headers: { Authorization: `Bearer ${horizonToken}` },
    });
    expect(forbiddenPlatform.status()).toBe(403);

    // 4. Core Org Management Workflows: Department, Employee, Shift + Assignment, Terminals
    await page.goto("/settings");
    await page.getByRole("button", { name: "Structure & Terminals" }).click();
    await page.getByPlaceholder("Department name *").fill("Front Desk");
    await page.getByRole("button", { name: "Add Department" }).click();
    await expect(page.getByText("Front Desk").first()).toBeVisible();

    // Register two terminals: Lobby PC and HR PC
    await page.getByPlaceholder("Terminal Name (e.g. Lobby Tablet)").fill("Lobby PC");
    await page.getByPlaceholder("Device ID (e.g. LOBBY-01)").fill("HORIZON-LOBBY-1");
    await page.getByRole("button", { name: "Register Terminal" }).click();
    const tokenSpan = page.locator("span.break-all").first();
    await expect(tokenSpan).toContainText("ntk_");
    const lobbyTerminalToken = (await tokenSpan.textContent())!.trim();

    await page.getByPlaceholder("Terminal Name (e.g. Lobby Tablet)").fill("HR PC");
    await page.getByPlaceholder("Device ID (e.g. LOBBY-01)").fill("HORIZON-HR-2");
    await page.getByRole("button", { name: "Register Terminal" }).click();
    await expect(tokenSpan).not.toHaveText(lobbyTerminalToken);
    const hrTerminalToken = (await tokenSpan.textContent())!.trim();

    // Create Employee with password
    await page.goto("/employees");
    await page.getByRole("button", { name: "Register Employee" }).click();
    await page.getByPlaceholder("EMP-101").fill("HTL-001");
    await page.getByPlaceholder("Min 8 characters").fill("EmployeePass!2026");
    await page.locator('input[required]').nth(2).fill("Mekdes");
    await page.locator('input[required]').nth(3).fill("Tadesse");
    await page.getByPlaceholder("+251911...").fill("+251911330001");
    await page.locator('input[type="date"]').fill("2026-01-01");
    await page.getByRole("button", { name: "Save Employee" }).click();
    await expect(page.getByText("HTL-001").first()).toBeVisible();

    // Create Shift and assign it to HTL-001
    await page.goto("/shifts");
    await page.getByPlaceholder("Shift Name (e.g. Night Shift)").fill("Morning Shift");
    await page.getByRole("button", { name: "Save Shift" }).click();
    await expect(page.locator("table").first().getByText("Morning Shift")).toBeVisible();

    const assignSelects = page.locator("form").nth(1).locator("select");
    await assignSelects.nth(0).selectOption({ index: 1 });
    await assignSelects.nth(1).selectOption({ index: 1 });
    await page.getByRole("button", { name: "Assign", exact: true }).click();
    await expect(page.locator("table").nth(1).getByText("Mekdes Tadesse")).toBeVisible();

    // 5. Cross-Organization Terminal Rejection on /
    await page.goto("/?org=grand-horizon-hotel");
    await page.getByLabel("Organization Terminal Token").fill(betaTerminalToken);
    await page.getByRole("button", { name: "Authorize Attendance Terminal" }).click();
    await expect(
      page.getByText("Terminal is not authorized for the requested organization.")
    ).toBeVisible();

    // 6. Authorize Lobby PC and run full Employee ID + Password Check-In & Check-Out workflow
    await page.getByLabel("Organization Terminal Token").fill(lobbyTerminalToken);
    await page.getByRole("button", { name: "Authorize Attendance Terminal" }).click();
    await expect(page.getByText("Lobby PC").first()).toBeVisible();

    await page.getByLabel("1. Assigned Shift").selectOption({ index: 1 });
    await page.getByLabel("2. Employee ID").fill("HTL-001");
    await page.getByLabel("3. Password").fill("EmployeePass!2026");
    await page.getByRole("button", { name: "Check In" }).click();
    await expect(page.getByText("Check-in recorded for Mekdes Tadesse")).toBeVisible();

    // Form automatically reset for next employee
    await expect(page.getByLabel("1. Assigned Shift")).toHaveValue("");
    await expect(page.getByLabel("2. Employee ID")).toHaveValue("");
    await expect(page.getByLabel("3. Password")).toHaveValue("");

    await page.getByLabel("1. Assigned Shift").selectOption({ index: 1 });
    await page.getByLabel("2. Employee ID").fill("HTL-001");
    await page.getByLabel("3. Password").fill("EmployeePass!2026");
    await page.getByRole("button", { name: "Check Out" }).click();
    await expect(page.getByText("Check-out recorded for Mekdes Tadesse")).toBeVisible();

    // 7. Revoke Lobby PC in Settings -> Lobby PC immediately loses authorization
    await page.goto("/settings");
    await page.getByRole("button", { name: "Structure & Terminals" }).click();
    const lobbyRow = page.locator("tr", { hasText: "HORIZON-LOBBY-1" });
    await lobbyRow.getByRole("button", { name: "Revoke" }).click();
    await expect(page.getByText("permanently revoked")).toBeVisible();

    await page.goto("/");
    await expect(
      page.getByText("Terminal is unauthorized or deactivated")
    ).toBeVisible();
    await expect(page.getByLabel("1. Assigned Shift")).toHaveCount(0);

    // 8. Second registered terminal (HR PC) still works cleanly
    await page.getByLabel("Organization Terminal Token").fill(hrTerminalToken);
    await page.getByRole("button", { name: "Authorize Attendance Terminal" }).click();
    await expect(page.getByText("HR PC").first()).toBeVisible();
    await page.getByLabel("1. Assigned Shift").selectOption({ index: 1 });
    await page.getByLabel("2. Employee ID").fill("HTL-001");
    await page.getByLabel("3. Password").fill("EmployeePass!2026");
    await page.getByRole("button", { name: "Check In" }).click();
    await expect(page.getByText("Check-in recorded for Mekdes Tadesse")).toBeVisible();

    // 9. Verify legacy /terminal?token=... strips token from URL bar and /attendance/my/check-in is removed
    const selfServiceCheck = await request.post(`${API_BASE}/attendance/my/check-in`, {
      headers: { Authorization: `Bearer ${horizonToken}` },
    });
    expect(selfServiceCheck.status()).toBe(404);

    await page.goto(`/terminal?token=${encodeURIComponent(hrTerminalToken)}`);
    await expect(page.getByText("HR PC").first()).toBeVisible();
    await expect(page).not.toHaveURL(/token=/);
  });

  test("Platform Admin sign-out, clean login on Back, session refresh, auto-dismissing notices, and low request overhead", async ({
    page,
    request,
  }) => {
    const consoleErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });

    const apiCallsAfterLogin: string[] = [];
    let trackingCalls = false;
    page.on("request", (req) => {
      if (trackingCalls && req.url().startsWith(API_BASE)) {
        apiCallsAfterLogin.push(new URL(req.url()).pathname);
      }
    });

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/");

    await page.getByLabel("Email address").fill(PLATFORM_EMAIL);
    await page.getByLabel("Password", { exact: true }).fill(PLATFORM_PASS);

    trackingCalls = true;
    const t0 = Date.now();
    await page.getByRole("button", { name: "Sign In", exact: true }).click();
    await expect(page).toHaveURL(/\/platform/);
    await expect(
      page.getByRole("heading", { name: "Platform Owner Console" })
    ).toBeVisible();
    const loginToConsoleMs = Date.now() - t0;
    trackingCalls = false;

    expect(loginToConsoleMs).toBeLessThan(5000);
    // Initial Platform Console load should only fetch login + analytics + organizations (no eager users/settings/audit/me/notifications)
    expect(apiCallsAfterLogin).not.toContain("/api/v1/platform/users");
    expect(apiCallsAfterLogin).not.toContain("/api/v1/platform/settings");
    expect(apiCallsAfterLogin).not.toContain("/api/v1/platform/audit-logs");
    expect(apiCallsAfterLogin).not.toContain("/api/v1/auth/me");
    expect(apiCallsAfterLogin).not.toContain("/api/v1/notifications");

    // 1. Navigating Back to / must show clean unpopulated form with NO "Signed in as" or "Open" banner
    await page.goBack();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByText(`Signed in as ${PLATFORM_EMAIL}`)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Open", exact: true })).toHaveCount(0);
    await expect(page.getByLabel("Email address")).toHaveValue("");
    await expect(page.getByLabel("Password", { exact: true })).toHaveValue("");

    // 2. Navigating forward / reloading /platform preserves legitimate authenticated session
    await page.goto("/platform");
    await expect(
      page.getByRole("heading", { name: "Platform Owner Console" })
    ).toBeVisible();
    await page.reload();
    await expect(
      page.getByRole("heading", { name: "Platform Owner Console" })
    ).toBeVisible();

    // 3. Notifications: manual dismissal AND automatic dismissal (~4s) on Platform Settings
    await page.getByRole("button", { name: "Platform Settings" }).click();
    await page.getByRole("button", { name: "Save Platform Settings" }).click();
    const noticeBanner = page.getByRole("status");
    await expect(noticeBanner).toContainText("Platform settings updated.");

    await page.getByRole("button", { name: "Dismiss notification" }).click();
    await expect(noticeBanner).toHaveCount(0);

    await page.getByRole("button", { name: "Save Platform Settings" }).click();
    await expect(noticeBanner).toContainText("Platform settings updated.");
    await expect(noticeBanner).toHaveCount(0, { timeout: 6500 });

    // 4. Visible Sign Out button revokes session & prevents Back button from restoring usable console
    const refreshToken = await page.evaluate(() =>
      localStorage.getItem("noram_refresh_token")
    );
    expect(refreshToken).toBeTruthy();

    const signOutBtn = page.getByRole("button", { name: "Sign Out" });
    await expect(signOutBtn).toBeVisible();
    await signOutBtn.click();

    await expect(page).toHaveURL(/\/$/);
    await expect(
      page.getByRole("region", { name: "Administrator Sign-In" })
    ).toBeVisible();
    const postLogoutStorage = await page.evaluate(() => ({
      access: localStorage.getItem("noram_access_token"),
      refresh: localStorage.getItem("noram_refresh_token"),
      profile: sessionStorage.getItem("noram_user_profile"),
    }));
    expect(postLogoutStorage.access).toBeNull();
    expect(postLogoutStorage.refresh).toBeNull();
    expect(postLogoutStorage.profile).toBeNull();

    const refreshRes = await request.post(`${API_BASE}/auth/refresh`, {
      data: { refresh_token: refreshToken },
    });
    expect(refreshRes.status()).toBe(401);

    // Refreshing / after logout preserves the clean dual-portal landing page
    await page.reload();
    await expect(page).toHaveURL(/\/$/);
    await expect(
      page.getByRole("region", { name: "Employee Attendance Portal" })
    ).toBeVisible();
    await expect(
      page.getByRole("region", { name: "Administrator Sign-In" })
    ).toBeVisible();

    // Browser Back must not restore Platform Console
    await page.goBack();
    await expect(page).toHaveURL(/\/$/);
    await expect(
      page.getByRole("heading", { name: "Platform Owner Console" })
    ).toHaveCount(0);
    await expect(page.getByText(`Signed in as ${PLATFORM_EMAIL}`)).toHaveCount(0);

    // Direct navigation to /platform while signed out must redirect to /
    await page.goto("/platform");
    await expect(page).toHaveURL(/\/$/);
    await expect(
      page.getByRole("heading", { name: "Platform Owner Console" })
    ).toHaveCount(0);
    expect(consoleErrors).toEqual([]);
  });

  test("A & B: Multi-page browser Back navigation after logout blocks Platform Admin and Org Admin dashboards", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });

    // A. Platform Admin: sign in via / (verify /login redirects to /), visit multiple states -> Sign Out -> / -> Back
    await page.goto("/login");
    await expect(page).toHaveURL(/\/$/);
    await page.getByLabel("Email address").fill(PLATFORM_EMAIL);
    await page.getByLabel("Password", { exact: true }).fill(PLATFORM_PASS);
    await page.getByRole("button", { name: "Sign In", exact: true }).click();
    await expect(page).toHaveURL(/\/platform/);
    await expect(
      page.getByRole("heading", { name: "Platform Owner Console" })
    ).toBeVisible();

    await page.goto("/platform?view=audit");
    await expect(
      page.getByRole("heading", { name: "Platform Owner Console" })
    ).toBeVisible();

    await page.getByRole("button", { name: "Sign Out" }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(
      page.getByRole("region", { name: "Administrator Sign-In" })
    ).toBeVisible();

    await page.goBack();
    await expect(page).toHaveURL(/\/$/);
    await expect(
      page.getByRole("heading", { name: "Platform Owner Console" })
    ).toHaveCount(0);

    // B. Organization Admin: sign in via /, /dashboard -> /employees -> /settings -> Sign Out -> / -> repeated Back
    await page.getByLabel("Email address").fill("admin@horizon.example.com");
    await page.getByLabel("Password", { exact: true }).fill("HorizonAdmin!2026");
    await page.getByRole("button", { name: "Sign In", exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard/);
    await expect(
      page.getByRole("heading", { name: "Workforce Attendance Overview" })
    ).toBeVisible();

    await page.getByRole("link", { name: "Employees" }).click();
    await expect(page).toHaveURL(/\/employees/);
    await expect(
      page.getByRole("heading", { name: "Employee Directory" })
    ).toBeVisible();

    await page.getByRole("link", { name: "Organization Settings" }).click();
    await expect(page).toHaveURL(/\/settings/);
    await expect(
      page.getByRole("heading", { name: "Organization Settings" })
    ).toBeVisible();

    await page.getByRole("button", { name: "Sign Out" }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(
      page.getByRole("region", { name: "Administrator Sign-In" })
    ).toBeVisible();

    // Repeated browser Back steps across previous protected routes must never expose dashboard UI
    await page.goBack();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole("heading", { name: "Employee Directory" })).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: "Workforce Attendance Overview" })
    ).toHaveCount(0);

    await page.goBack();
    await expect(page).toHaveURL(/\/$/);
    await expect(
      page.getByRole("heading", { name: "Workforce Attendance Overview" })
    ).toHaveCount(0);
  });

  test("C: Failed token refresh clears React auth state and redirects immediately to /", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/");
    await page.getByLabel("Email address").fill("admin@horizon.example.com");
    await page.getByLabel("Password", { exact: true }).fill("HorizonAdmin!2026");
    await page.getByRole("button", { name: "Sign In", exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard/);

    await page.route("**/api/v1/employees**", async (route) => {
      await route.fulfill({
        status: 401,
        contentType: "application/json",
        body: JSON.stringify({ detail: "Token expired" }),
      });
    });
    await page.route("**/api/v1/auth/refresh", async (route) => {
      await route.fulfill({
        status: 401,
        contentType: "application/json",
        body: JSON.stringify({ detail: "Refresh token revoked" }),
      });
    });

    await page.getByRole("link", { name: "Employees" }).click();

    await expect(page).toHaveURL(/\/$/);
    const storageState = await page.evaluate(() => ({
      access: localStorage.getItem("noram_access_token"),
      refresh: localStorage.getItem("noram_refresh_token"),
      profile: sessionStorage.getItem("noram_user_profile"),
    }));
    expect(storageState.access).toBeNull();
    expect(storageState.refresh).toBeNull();
    expect(storageState.profile).toBeNull();
    await expect(page.getByRole("heading", { name: "Employee Directory" })).toHaveCount(0);
  });

  test("D: Cross-tab account switching and logout synchronize across tabs immediately", async ({
    context,
  }) => {
    const pageA = await context.newPage();
    await pageA.setViewportSize({ width: 1280, height: 800 });
    await pageA.goto("/");
    await pageA.getByLabel("Email address").fill("admin@horizon.example.com");
    await pageA.getByLabel("Password", { exact: true }).fill("HorizonAdmin!2026");
    await pageA.getByRole("button", { name: "Sign In", exact: true }).click();
    await expect(pageA).toHaveURL(/\/dashboard/);
    await expect(pageA.getByText("Grand Horizon Hotel").first()).toBeVisible();
    await expect(pageA.getByText("Horizon Admin").first()).toBeVisible();

    const pageB = await context.newPage();
    await pageB.setViewportSize({ width: 1280, height: 800 });
    await pageB.goto("/");
    await pageB.getByLabel("Email address").fill("admin@betaclinic.example.com");
    await pageB.getByLabel("Password", { exact: true }).fill("BetaAdmin!2026");
    await pageB.getByRole("button", { name: "Sign In", exact: true }).click();
    await expect(pageB).toHaveURL(/\/dashboard/);
    await expect(pageB.getByText("Beta Care Clinic").first()).toBeVisible();

    // Tab A must synchronize to Beta Care Clinic (Beta Admin) via storage event + /auth/me
    await expect(pageA.getByText("Beta Care Clinic").first()).toBeVisible();
    await expect(pageA.getByText("Beta Admin").first()).toBeVisible();
    await expect(pageA.getByText("Horizon Admin")).toHaveCount(0);

    // Signing out in Tab B must immediately redirect both tabs to /
    await pageB.getByRole("button", { name: "Sign Out" }).click();
    await expect(pageB).toHaveURL(/\/$/);
    await expect(pageA).toHaveURL(/\/$/);

    await pageA.close();
    await pageB.close();
  });

  test("E: Delayed in-flight /auth/me cannot overwrite or clear a newer login", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });

    // Start with an authenticated Org Admin session via /, then reload /
    await page.goto("/");
    await page.getByLabel("Email address").fill("admin@horizon.example.com");
    await page.getByLabel("Password", { exact: true }).fill("HorizonAdmin!2026");
    await page.getByRole("button", { name: "Sign In", exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard/);

    const staleOrgProfile = await page.evaluate(() =>
      sessionStorage.getItem("noram_user_profile")
    );
    expect(staleOrgProfile).toContain("admin@horizon.example.com");

    let releaseDelayedAuthMe!: () => void;
    const delayedAuthMeGate = new Promise<void>((resolve) => {
      releaseDelayedAuthMe = resolve;
    });
    let markAuthMeStarted!: () => void;
    const authMeStarted = new Promise<void>((resolve) => {
      markAuthMeStarted = resolve;
    });

    await page.route("**/api/v1/auth/me", async (route) => {
      markAuthMeStarted();
      await delayedAuthMeGate;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: staleOrgProfile!,
      });
    });

    await page.goto("/");
    await authMeStarted;

    // While old /auth/me (returning Horizon Org Admin) is stalled in-flight, sign in as Platform Admin
    await page.getByLabel("Email address").fill(PLATFORM_EMAIL);
    await page.getByLabel("Password", { exact: true }).fill(PLATFORM_PASS);
    await page.getByRole("button", { name: "Sign In", exact: true }).click();
    await expect(page).toHaveURL(/\/platform/);
    await expect(
      page.getByRole("heading", { name: "Platform Owner Console" })
    ).toBeVisible();

    // Release the stale 200 /auth/me response — Platform Admin session must NOT be overwritten
    releaseDelayedAuthMe();
    await page.waitForLoadState("networkidle");

    await expect(page).toHaveURL(/\/platform/);
    await expect(
      page.getByRole("heading", { name: "Platform Owner Console" })
    ).toBeVisible();
    const activeState = await page.evaluate(() => ({
      access: localStorage.getItem("noram_access_token"),
      profileRaw: sessionStorage.getItem("noram_user_profile"),
    }));
    expect(activeState.access).toBeTruthy();
    expect(activeState.profileRaw).toContain(PLATFORM_EMAIL);
  });
});
