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

  test("F: Org Admin recovers open PIN session and assigns unlinked session while unauthorized employees see no manager actions", async ({
    page,
    request,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });

    // Log in as Horizon Org Admin via API to set up a PIN-only employee + an employee user
    const adminLogin = await request.post(`${API_BASE}/auth/login`, {
      data: { email: "admin@horizon.example.com", password: "HorizonAdmin!2026" },
    });
    expect(adminLogin.ok()).toBeTruthy();
    const adminToken = (await adminLogin.json()).access_token as string;
    const adminHeaders = { Authorization: `Bearer ${adminToken}` };

    const pinEmpRes = await request.post(`${API_BASE}/employees`, {
      headers: adminHeaders,
      data: {
        employee_code: "D1-PIN-01",
        first_name: "Lema",
        last_name: "Kebede",
        phone_number: "+251911666777",
        employment_start_date: "2026-01-01",
        pin: "2468",
      },
    });
    expect(pinEmpRes.ok()).toBeTruthy();
    const pinEmpId = (await pinEmpRes.json()).id as string;

    const workerEmpRes = await request.post(`${API_BASE}/employees`, {
      headers: adminHeaders,
      data: {
        employee_code: "D1-EMP-02",
        first_name: "Rahel",
        last_name: "Tsegaye",
        email: "rahel.d1@horizon.example.com",
        phone_number: "+251911666778",
        employment_start_date: "2026-01-01",
        pin: "1357",
        create_user_account: true,
        user_password: "WorkerD1!2026",
      },
    });
    expect(workerEmpRes.ok()).toBeTruthy();

    const termRes = await request.post(`${API_BASE}/terminals`, {
      headers: adminHeaders,
      data: { name: "D1 Recovery Kiosk", device_identifier: "HRZ-D1-KIOSK" },
    });
    expect(termRes.ok()).toBeTruthy();
    const termToken = (await termRes.json()).terminal_token as string;

    // PIN-only employee punches in via kiosk without any assigned shift -> open & unlinked session
    const ciRes = await request.post(`${API_BASE}/terminals/kiosk/check-in`, {
      headers: { "X-Terminal-Token": termToken },
      data: { employee_code: "D1-PIN-01", pin: "2468" },
    });
    expect(ciRes.ok()).toBeTruthy();
    const openSessionId = (await ciRes.json()).session_id as string;

    // Create Recovery Shift and assign D1-PIN-01 AFTER check-in so the existing session stays unlinked
    // while Lema Kebede becomes eligible for manager shift linking during review
    const recShiftRes = await request.post(`${API_BASE}/shifts`, {
      headers: adminHeaders,
      data: {
        name: "Recovery Shift",
        shift_type: "morning",
        start_time: "08:00:00",
        end_time: "17:00:00",
        grace_period_minutes: 10,
        expected_work_minutes: 540,
        break_duration_minutes: 60,
      },
    });
    expect(recShiftRes.ok()).toBeTruthy();
    const recShiftId = (await recShiftRes.json()).id as string;

    const assignEmpShiftRes = await request.post(`${API_BASE}/shifts/assignments`, {
      headers: adminHeaders,
      data: {
        shift_id: recShiftId,
        employee_id: pinEmpId,
        effective_from: "2026-01-01",
      },
    });
    expect(assignEmpShiftRes.ok()).toBeTruthy();

    // Ordinary employee cannot call manager resolution API
    const workerLogin = await request.post(`${API_BASE}/auth/login`, {
      data: { email: "rahel.d1@horizon.example.com", password: "WorkerD1!2026" },
    });
    expect(workerLogin.ok()).toBeTruthy();
    const workerToken = (await workerLogin.json()).access_token as string;
    const unauthResolve = await request.post(
      `${API_BASE}/attendance/sessions/${openSessionId}/resolve`,
      {
        headers: { Authorization: `Bearer ${workerToken}` },
        data: { check_out_at: new Date().toISOString(), reason: "Forbidden" },
      }
    );
    expect(unauthResolve.status()).toBe(403);

    // Ordinary employee UI on /attendance shows no manager Resolve / Assign Shift buttons
    await page.goto("/");
    await page.getByLabel("Email address").fill("rahel.d1@horizon.example.com");
    await page.getByLabel("Password", { exact: true }).fill("WorkerD1!2026");
    await page.getByRole("button", { name: "Sign In", exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard/);
    await page.goto("/attendance");
    await expect(page.getByRole("heading", { name: "Attendance Records" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Resolve" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Assign Shift" })).toHaveCount(0);

    // Sign out employee and sign in as Org Admin
    await page.getByRole("button", { name: "Sign Out" }).click();
    await expect(page).toHaveURL(/\/$/);
    await page.getByLabel("Email address").fill("admin@horizon.example.com");
    await page.getByLabel("Password", { exact: true }).fill("HorizonAdmin!2026");
    await page.getByRole("button", { name: "Sign In", exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard/);

    await page.goto("/attendance");
    const row = page.locator("tr", { hasText: "Lema Kebede" });
    await expect(row).toBeVisible();
    await expect(row.locator("span", { hasText: "Unassigned" })).toBeVisible();

    // Open Assign Shift modal and link the unlinked session to Recovery Shift
    await row.getByRole("button", { name: "Assign Shift" }).click();
    await expect(page.getByRole("heading", { name: "Review Unassigned Session" })).toBeVisible();
    await page.locator("#assign-shift-select").selectOption(recShiftId);
    await page.locator("#assign-reason").fill("Supervisor linked unlinked kiosk punch to Recovery Shift");
    await page.getByRole("button", { name: "Assign & Recalculate" }).click();

    await expect(
      page.getByText(/Assigned shift and recalculated attendance for Lema Kebede/i)
    ).toBeVisible();
    await expect(row.getByText("Recovery Shift")).toBeVisible();
    await expect(row.getByRole("button", { name: "Assign Shift" })).toHaveCount(0);

    // Open Resolve modal and resolve the open PIN-only session
    await row.getByRole("button", { name: "Resolve" }).click();
    await expect(page.getByRole("heading", { name: "Resolve Open Session" })).toBeVisible();
    await page.locator("#resolve-checkout-time").fill("23:59");
    await page.locator("#resolve-reason").fill("Gate supervisor verified end of shift");
    await page.getByRole("button", { name: "Confirm Resolution" }).click();

    await expect(page.getByText(/Resolved open session for Lema Kebede/i)).toBeVisible();
    await expect(row.getByRole("button", { name: "Resolve" })).toHaveCount(0);

    // PIN-only employee can check in again after resolution!
    const nextCi = await request.post(`${API_BASE}/terminals/kiosk/check-in`, {
      headers: { "X-Terminal-Token": termToken },
      data: { employee_code: "D1-PIN-01", pin: "2468" },
    });
    expect(nextCi.ok()).toBeTruthy();
  });

  test("G: Org Admin creates overnight shift with custom times, edits existing shift times across reload, and preserves assignments", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/");
    await page.getByLabel("Email address").fill("admin@horizon.example.com");
    await page.getByLabel("Password", { exact: true }).fill("HorizonAdmin!2026");
    await page.getByRole("button", { name: "Sign In", exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard/);

    await page.goto("/shifts");
    await expect(page.getByRole("heading", { name: "Shifts & Schedules" })).toBeVisible();

    // 1. Create overnight shift (22:00 - 06:00) -> auto-derives crosses_midnight
    await page.getByPlaceholder("Shift Name (e.g. Night Shift)").fill("Overnight Gate");
    await page.locator("#create-shift-start").fill("22:00");
    await page.locator("#create-shift-end").fill("06:00");
    await expect(page.getByText(/22:00 – 06:00 \(24h • Overnight \(\+1d\) • 8h\)/)).toBeVisible();
    await page.getByRole("button", { name: "Save Shift" }).click();

    await expect(page.getByText(/Created shift 'Overnight Gate' \(22:00 – 06:00\)/i)).toBeVisible();
    const overnightRow = page.locator("table").first().locator("tr", { hasText: "Overnight Gate" });
    await expect(overnightRow).toContainText("22:00 – 06:00 (+1d)");
    await expect(overnightRow).toContainText("Yes (Next Day)");

    // 2. Edit Overnight Gate name and times -> 21:30 - 05:45
    await overnightRow.getByRole("button", { name: "Edit Overnight Gate" }).click();
    await expect(page.getByRole("heading", { name: "Edit Shift" })).toBeVisible();
    await page.locator("#edit-shift-name").fill("Gate Security Night");
    await page.locator("#edit-shift-start").fill("21:30");
    await page.locator("#edit-shift-end").fill("05:45");
    await page.getByRole("button", { name: "Save Changes" }).click();

    await expect(page.getByText(/Updated shift 'Gate Security Night' \(21:30 – 05:45\)/i)).toBeVisible();

    // 3. Edit Morning Shift (which already has HTL-001 assignment) -> 07:30 - 16:30
    const morningRow = page.locator("table").first().locator("tr", { hasText: "Morning Shift" });
    await morningRow.getByRole("button", { name: "Edit Morning Shift" }).click();
    await page.locator("#edit-shift-start").fill("07:30");
    await page.locator("#edit-shift-end").fill("16:30");
    await page.getByRole("button", { name: "Save Changes" }).click();
    await expect(page.getByText(/Updated shift 'Morning Shift' \(07:30 – 16:30\)/i)).toBeVisible();

    // 4. Reload and confirm persisted times + intact assignments
    await page.reload();
    const reloadedNight = page.locator("table").first().locator("tr", { hasText: "Gate Security Night" });
    await expect(reloadedNight).toContainText("21:30 – 05:45 (+1d)");
    await expect(reloadedNight).toContainText("Yes (Next Day)");

    const reloadedMorning = page.locator("table").first().locator("tr", { hasText: "Morning Shift" });
    await expect(reloadedMorning).toContainText("07:30 – 16:30");
    await expect(reloadedMorning).toContainText("No");

    const assignmentsTable = page.locator("table").nth(1);
    await expect(
      assignmentsTable.locator("tr", { hasText: "Morning Shift" }).filter({ hasText: "Mekdes Tadesse" })
    ).toBeVisible();

    // 5. Validation rejects identical start and end times inside edit modal
    await reloadedNight.getByRole("button", { name: "Edit Gate Security Night" }).click();
    await page.locator("#edit-shift-start").fill("10:00");
    await page.locator("#edit-shift-end").fill("10:00");
    await page.getByRole("button", { name: "Save Changes" }).click();
    await expect(page.getByRole("alert").getByText("Start time and end time cannot be identical.")).toBeVisible();
    await page.getByRole("button", { name: "Cancel" }).click();
  });

  test("H: Org Admin creates employee leave without linked employee profile, validates dates, and approves request", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/");
    await page.getByLabel("Email address").fill("admin@horizon.example.com");
    await page.getByLabel("Password", { exact: true }).fill("HorizonAdmin!2026");
    await page.getByRole("button", { name: "Sign In", exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard/);

    await page.goto("/leave");
    await expect(page.getByRole("heading", { name: "Leave Management" })).toBeVisible();
    await expect(page.getByText(/No employee profile linked to your user account/i)).toHaveCount(0);

    // Visible form labels and Employee selector populated only with Horizon employees
    await expect(page.getByLabel(/Employee \*/i)).toBeVisible();
    await expect(page.getByLabel(/Leave Type \*/i)).toBeVisible();
    await expect(page.getByLabel(/Start Date \*/i)).toBeVisible();
    await expect(page.getByLabel(/End Date \*/i)).toBeVisible();
    await expect(page.getByLabel(/Reason \*/i)).toBeVisible();

    await page.locator("#leave-employee-search").fill("HTL-001");
    const employeeOptions = await page.locator("#leave-employee-select option").allTextContents();
    expect(employeeOptions.some((text) => text.includes("Mekdes Tadesse (HTL-001)"))).toBeTruthy();

    const targetOptionValue = await page
      .locator("#leave-employee-select option", { hasText: "Mekdes Tadesse (HTL-001)" })
      .getAttribute("value");
    expect(targetOptionValue).toBeTruthy();
    await page.locator("#leave-employee-select").selectOption(targetOptionValue!);

    // Reject End Date earlier than Start Date
    await page.locator("#leave-start-date").fill("2026-12-15");
    await page.locator("#leave-end-date").fill("2026-12-10");
    await page.locator("#leave-reason").fill("Family travel to Hawassa");
    await page.getByRole("button", { name: "Submit Leave" }).click();
    await expect(page.getByText("End Date cannot be earlier than Start Date.")).toBeVisible();

    // Fix dates and submit valid pending leave record
    await page.locator("#leave-start-date").fill("2026-12-10");
    await page.locator("#leave-end-date").fill("2026-12-12");
    await page.getByRole("button", { name: "Submit Leave" }).click();

    await expect(page.getByText(/Submitted leave request for Mekdes Tadesse/i)).toBeVisible();
    const leaveRow = page
      .locator("table")
      .locator("tr", { hasText: "Mekdes Tadesse" })
      .filter({ hasText: "2026-12-10 – 2026-12-12" });
    await expect(leaveRow).toBeVisible();
    await expect(leaveRow.getByText("Pending")).toBeVisible();

    // Approve via existing approval workflow and verify persistence on reload
    await leaveRow.getByRole("button", { name: "Approve leave for Mekdes Tadesse" }).click();
    await expect(page.getByText("Leave request approved.")).toBeVisible();
    await expect(leaveRow.getByText("Approved")).toBeVisible();

    await page.reload();
    const reloadedRow = page
      .locator("table")
      .locator("tr", { hasText: "Mekdes Tadesse" })
      .filter({ hasText: "2026-12-10 – 2026-12-12" });
    await expect(reloadedRow.getByText("Approved")).toBeVisible();
  });

  test("I: Employee Portal displays dynamic organization name, live org clock below timezone, bolder terminal badge, and safe fallbacks", async ({
    page,
    request,
  }) => {
    const horizonLogin = await request.post(`${API_BASE}/auth/login`, {
      data: { email: "admin@horizon.example.com", password: "HorizonAdmin!2026" },
    });
    expect(horizonLogin.status()).toBe(200);
    const horizonJwt = (await horizonLogin.json()).access_token as string;
    const horizonTermRes = await request.post(`${API_BASE}/terminals`, {
      headers: { Authorization: `Bearer ${horizonJwt}` },
      data: { name: "Horizon Clock Desk", device_identifier: "HORIZON-CLOCK-1" },
    });
    expect(horizonTermRes.status()).toBe(201);
    const horizonTermToken = (await horizonTermRes.json()).terminal_token as string;

    const betaLogin = await request.post(`${API_BASE}/auth/login`, {
      data: { email: "admin@betaclinic.example.com", password: "BetaAdmin!2026" },
    });
    expect(betaLogin.status()).toBe(200);
    const betaJwt = (await betaLogin.json()).access_token as string;
    const betaTermRes = await request.post(`${API_BASE}/terminals`, {
      headers: { Authorization: `Bearer ${betaJwt}` },
      data: { name: "Beta Clock Desk", device_identifier: "BETA-CLOCK-1" },
    });
    expect(betaTermRes.status()).toBe(201);
    const betaTermToken = (await betaTermRes.json()).terminal_token as string;

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/");

    // Authorize Horizon terminal via UI
    await page.getByLabel("Organization Terminal Token").fill(horizonTermToken);
    await page.getByRole("button", { name: "Authorize Attendance Terminal" }).click();

    const portalRegion = page.getByRole("region", { name: "Employee Attendance Portal" });
    const heading = portalRegion.getByTestId("portal-organization-heading");
    await expect(heading).toHaveText("Grand Horizon Hotel");
    await expect(heading).not.toContainText("NORAM Digital Solutions");

    // Verify bolder Employee Attendance Terminal badge
    const badge = portalRegion.getByTestId("portal-terminal-badge");
    await expect(badge).toContainText("Employee Attendance Terminal");
    const badgeFontWeight = await badge.evaluate((el) =>
      Number(window.getComputedStyle(el).fontWeight)
    );
    expect(badgeFontWeight).toBeGreaterThanOrEqual(600);

    // Verify live clock appears directly beneath timezone label and ticks cleanly
    const tzLabel = portalRegion.getByTestId("portal-organization-timezone");
    const liveClock = portalRegion.getByTestId("portal-live-clock");
    const liveTime = portalRegion.getByTestId("portal-live-clock-time");
    const liveDate = portalRegion.getByTestId("portal-live-clock-date");
    await expect(tzLabel).toHaveText("Africa/Addis_Ababa");
    await expect(liveClock).toBeVisible();
    await expect(liveTime).toHaveText(/\d{1,2}:\d{2}:\d{2}/);
    await expect(liveDate).toHaveText(/[A-Za-z]+, [A-Za-z]+ \d{1,2}, \d{4}/);

    const tzBox = await tzLabel.boundingBox();
    const clockBox = await liveClock.boundingBox();
    expect(tzBox).not.toBeNull();
    expect(clockBox).not.toBeNull();
    expect(clockBox!.y).toBeGreaterThanOrEqual(tzBox!.y + tzBox!.height - 1);

    const firstReading = (await liveTime.textContent())!.trim();
    await page.waitForTimeout(1300);
    const secondReading = (await liveTime.textContent())!.trim();
    expect(secondReading).not.toEqual(firstReading);

    // Responsive check on 390px mobile viewport
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(heading).toBeVisible();
    await expect(badge).toBeVisible();
    await expect(liveTime).toBeVisible();
    const hasMobileOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1
    );
    expect(hasMobileOverflow).toBe(false);

    // Switch terminal token to Beta Care Clinic -> portal heading updates dynamically
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.evaluate((token) => {
      localStorage.setItem("noram_terminal_token", token);
    }, betaTermToken);
    await page.reload();
    await expect(portalRegion.getByTestId("portal-organization-heading")).toHaveText("Beta Care Clinic");
    await expect(portalRegion.getByTestId("portal-organization-timezone")).toHaveText("Africa/Addis_Ababa");
    await expect(portalRegion.getByTestId("portal-live-clock-time")).toHaveText(/\d{1,2}:\d{2}:\d{2}/);

    // Blank organization_name fallback -> safe neutral heading "Employee Attendance Terminal"
    await page.route("**/api/v1/attendance/portal/context*", async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      await route.fulfill({
        response,
        json: { ...json, organization_name: "   " },
      });
    });
    await page.reload();
    await expect(portalRegion.getByTestId("portal-organization-heading")).toHaveText(
      "Employee Attendance Terminal"
    );
    await page.unroute("**/api/v1/attendance/portal/context*");

    // Unauthorized/invalid terminal token must fail and never leak org name
    await page.evaluate(() => {
      localStorage.setItem("noram_terminal_token", "ntk_invalid_terminal_token");
    });
    await page.reload();
    await expect(portalRegion.getByTestId("portal-organization-heading")).toHaveText(
      "Authorized Workstation Attendance"
    );
    await expect(page.getByText("Beta Care Clinic")).toHaveCount(0);
  });

  test("J: Employee Portal (/ and /terminal) and Admin Sign-In reset cleanly only on success, preserve failed values, and stay clean across panel switches, Back navigation, and Sign Out", async ({
    page,
    request,
  }) => {
    const horizonLogin = await request.post(`${API_BASE}/auth/login`, {
      data: { email: "admin@horizon.example.com", password: "HorizonAdmin!2026" },
    });
    expect(horizonLogin.status()).toBe(200);
    const horizonJwt = (await horizonLogin.json()).access_token as string;

    const termRes = await request.post(`${API_BASE}/terminals`, {
      headers: { Authorization: `Bearer ${horizonJwt}` },
      data: { name: "Reset Verification Desk", device_identifier: "RESET-DESK-1" },
    });
    expect(termRes.status()).toBe(201);
    const termToken = (await termRes.json()).terminal_token as string;

    const empRes = await request.post(`${API_BASE}/employees`, {
      headers: { Authorization: `Bearer ${horizonJwt}` },
      data: {
        employee_code: "RST-001",
        first_name: "Selam",
        last_name: "Bekele",
        phone_number: "+251911009988",
        employment_start_date: "2026-01-01",
        password: "ResetPass!2026",
        pin: "7391",
      },
    });
    expect(empRes.status()).toBe(201);
    const empId = (await empRes.json()).id as string;

    const shiftsRes = await request.get(`${API_BASE}/shifts`, {
      headers: { Authorization: `Bearer ${horizonJwt}` },
    });
    expect(shiftsRes.status()).toBe(200);
    const shifts = (await shiftsRes.json()) as { id: string; name: string }[];
    const targetShift = shifts.find((s) => s.name === "Morning Shift") ?? shifts[0];
    expect(targetShift).toBeTruthy();

    const assignRes = await request.post(`${API_BASE}/shifts/assignments`, {
      headers: { Authorization: `Bearer ${horizonJwt}` },
      data: {
        shift_id: targetShift.id,
        employee_id: empId,
        effective_from: "2026-01-01",
      },
    });
    expect(assignRes.status()).toBe(201);

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/");

    const portalRegion = page.getByRole("region", { name: "Employee Attendance Portal" });
    // Authorize terminal cleanly via UI
    await page.getByLabel("Organization Terminal Token").fill(termToken);
    await page.getByRole("button", { name: "Authorize Attendance Terminal" }).click();
    await expect(portalRegion.getByTestId("portal-organization-heading")).toHaveText(
      "Grand Horizon Hotel"
    );

    const shiftSelect = page.getByLabel("1. Assigned Shift");
    const empInput = page.getByLabel("2. Employee ID");
    const empPassInput = page.getByLabel("3. Password");
    const checkInBtn = page.getByRole("button", { name: "Check In" });
    const checkOutBtn = page.getByRole("button", { name: "Check Out" });

    // 1. Failed Check-In on /: preserve fields while processing AND after backend error
    await shiftSelect.selectOption(targetShift.id);
    await empInput.fill("RST-001");
    await empPassInput.fill("WrongPass!999");

    let releaseCheckIn!: () => void;
    const checkInGate = new Promise<void>((resolve) => {
      releaseCheckIn = resolve;
    });
    await page.route(
      "**/api/v1/attendance/portal/check-in",
      async (route) => {
        await checkInGate;
        await route.continue();
      },
      { times: 1 }
    );
    await checkInBtn.click();
    await expect(page.getByRole("button", { name: "Recording..." })).toBeDisabled();
    await expect(shiftSelect).toHaveValue(targetShift.id);
    await expect(empInput).toHaveValue("RST-001");
    await expect(empPassInput).toHaveValue("WrongPass!999");
    releaseCheckIn();

    await expect(page.getByText(/invalid.*password|invalid.*credentials/i)).toBeVisible();
    await expect(shiftSelect).toHaveValue(targetShift.id);
    await expect(empInput).toHaveValue("RST-001");
    await expect(empPassInput).toHaveValue("WrongPass!999");

    // 2. Successful Check-In on /: clear Shift, Employee ID, and Password; keep notification & terminal auth
    await empPassInput.fill("ResetPass!2026");
    await page.getByRole("button", { name: "Show password" }).click();
    await expect(empPassInput).toHaveAttribute("type", "text");
    await checkInBtn.click();
    await expect(page.getByText("Check-in recorded for Selam Bekele")).toBeVisible();
    await expect(shiftSelect).toHaveValue("");
    await expect(empInput).toHaveValue("");
    await expect(empPassInput).toHaveValue("");
    await expect(empPassInput).toHaveAttribute("type", "password");
    await expect(portalRegion.getByTestId("portal-organization-heading")).toHaveText(
      "Grand Horizon Hotel"
    );

    // 3. Failed Check-Out preserves fields, then Successful Check-Out clears all fields
    await shiftSelect.selectOption(targetShift.id);
    await empInput.fill("RST-001");
    await empPassInput.fill("WrongOut!999");
    await checkOutBtn.click();
    await expect(page.getByText(/invalid.*password|invalid.*credentials/i)).toBeVisible();
    await expect(shiftSelect).toHaveValue(targetShift.id);
    await expect(empInput).toHaveValue("RST-001");
    await expect(empPassInput).toHaveValue("WrongOut!999");

    await empPassInput.fill("ResetPass!2026");
    await checkOutBtn.click();
    await expect(page.getByText("Check-out recorded for Selam Bekele")).toBeVisible();
    await expect(shiftSelect).toHaveValue("");
    await expect(empInput).toHaveValue("");
    await expect(empPassInput).toHaveValue("");

    // 4. Kiosk /terminal: failed submission preserves Employee ID & PIN; successful Check-In & Check-Out clear them
    await page.goto("/terminal");
    const kioskId = page.getByLabel("Employee ID");
    const kioskPin = page.getByLabel("Attendance PIN");
    await expect(page.getByText("Grand Horizon Hotel")).toBeVisible();

    await kioskId.fill("RST-001");
    await kioskPin.fill("0000");
    await page.getByRole("button", { name: "Check In" }).click();
    await expect(page.getByText(/invalid.*pin|invalid.*credentials/i)).toBeVisible();
    await expect(kioskId).toHaveValue("RST-001");
    await expect(kioskPin).toHaveValue("0000");

    await kioskPin.fill("7391");
    await page.getByRole("button", { name: "Check In" }).click();
    await expect(page.getByText("Check-in recorded for Selam Bekele")).toBeVisible();
    await expect(kioskId).toHaveValue("");
    await expect(kioskPin).toHaveValue("");

    await kioskId.fill("RST-001");
    await kioskPin.fill("9999");
    await page.getByRole("button", { name: "Check Out" }).click();
    await expect(page.getByText(/invalid.*pin|invalid.*credentials/i)).toBeVisible();
    await expect(kioskId).toHaveValue("RST-001");
    await expect(kioskPin).toHaveValue("9999");

    await kioskPin.fill("7391");
    await page.getByRole("button", { name: "Check Out" }).click();
    await expect(page.getByText("Check-out recorded for Selam Bekele")).toBeVisible();
    await expect(kioskId).toHaveValue("");
    await expect(kioskPin).toHaveValue("");

    // 5. Admin Sign-In (/): failed preserves fields; in-flight preserves; success clears across Back, panel switch, & Sign Out
    await page.goto("/");
    const adminEmail = page.getByLabel("Email address");
    const adminPass = page.getByLabel("Password", { exact: true });
    const signInBtn = page.getByRole("button", { name: "Sign In", exact: true });

    await adminEmail.fill("admin@horizon.example.com");
    await adminPass.fill("WrongAdminPass!1");
    await signInBtn.click();
    await expect(page.getByText(/invalid/i)).toBeVisible();
    await expect(adminEmail).toHaveValue("admin@horizon.example.com");
    await expect(adminPass).toHaveValue("WrongAdminPass!1");

    await adminPass.fill("HorizonAdmin!2026");
    let releaseLogin!: () => void;
    const loginGate = new Promise<void>((resolve) => {
      releaseLogin = resolve;
    });
    await page.route(
      "**/api/v1/auth/login",
      async (route) => {
        await loginGate;
        await route.continue();
      },
      { times: 1 }
    );
    await signInBtn.click();
    await expect(page.getByRole("button", { name: "Signing in..." })).toBeDisabled();
    await expect(adminEmail).toHaveValue("admin@horizon.example.com");
    await expect(adminPass).toHaveValue("HorizonAdmin!2026");
    releaseLogin();

    await expect(page).toHaveURL(/\/dashboard/);
    await expect(
      page.getByRole("heading", { name: "Workforce Attendance Overview" })
    ).toBeVisible();

    // Browser Back to /: form must be clean, and switching panels keeps both panels clean + terminal authorized
    await page.goBack();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByLabel("Email address")).toHaveValue("");
    await expect(page.getByLabel("Password", { exact: true })).toHaveValue("");

    await page.getByRole("button", { name: "Employee Portal", exact: true }).click();
    await expect(portalRegion.getByTestId("portal-organization-heading")).toHaveText(
      "Grand Horizon Hotel"
    );
    await expect(page.getByLabel("1. Assigned Shift")).toHaveValue("");
    await expect(page.getByLabel("2. Employee ID")).toHaveValue("");
    await expect(page.getByLabel("3. Password")).toHaveValue("");

    await page.getByRole("button", { name: "Admin Sign-In", exact: true }).click();
    await expect(page.getByLabel("Email address")).toHaveValue("");
    await expect(page.getByLabel("Password", { exact: true })).toHaveValue("");

    // Return to dashboard (session persisted), then Sign Out -> back to / with clean fields and preserved terminal auth
    await page.goto("/dashboard");
    await expect(
      page.getByRole("heading", { name: "Workforce Attendance Overview" })
    ).toBeVisible();
    await page.getByRole("button", { name: "Sign Out" }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByLabel("Email address")).toHaveValue("");
    await expect(page.getByLabel("Password", { exact: true })).toHaveValue("");
    await expect(portalRegion.getByTestId("portal-organization-heading")).toHaveText(
      "Grand Horizon Hotel"
    );
    await expect(page.getByLabel("1. Assigned Shift")).toHaveValue("");
    await expect(page.getByLabel("2. Employee ID")).toHaveValue("");
    await expect(page.getByLabel("3. Password")).toHaveValue("");

    // Back navigation after logout stays on clean /
    await page.goBack();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByLabel("Email address")).toHaveValue("");
    await expect(page.getByLabel("Password", { exact: true })).toHaveValue("");
  });

  test("K: Credential autofill protection, cross-panel isolation across desktop/mobile, reload hygiene, and shared-storage safety", async ({
    page,
    request,
  }) => {
    const horizonLogin = await request.post(`${API_BASE}/auth/login`, {
      data: { email: "admin@horizon.example.com", password: "HorizonAdmin!2026" },
    });
    expect(horizonLogin.status()).toBe(200);
    const horizonJwt = (await horizonLogin.json()).access_token as string;
    const termRes = await request.post(`${API_BASE}/terminals`, {
      headers: { Authorization: `Bearer ${horizonJwt}` },
      data: { name: "Isolation Check Desk", device_identifier: "ISOLATION-DESK-1" },
    });
    expect(termRes.status()).toBe(201);
    const termToken = (await termRes.json()).terminal_token as string;

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/");

    // Authorize terminal via UI, return to 50/50 View, and assert all fields initialize empty
    await page.getByLabel("Organization Terminal Token").fill(termToken);
    await page.getByRole("button", { name: "Authorize Attendance Terminal" }).click();

    const portalRegion = page.getByRole("region", { name: "Employee Attendance Portal" });
    await expect(portalRegion.getByTestId("portal-organization-heading")).toHaveText(
      "Grand Horizon Hotel"
    );
    await page.getByRole("button", { name: "50/50 View" }).click();

    const empId = page.locator("#portal-employee-id");
    const empPass = page.locator("#portal-employee-password");
    const adminEmail = page.locator("#admin-email-input");
    const adminPass = page.locator("#admin-password-input");

    await expect(empId).toHaveValue("");
    await expect(empPass).toHaveValue("");
    await expect(empPass).toHaveAttribute("type", "password");
    await expect(adminEmail).toHaveValue("");
    await expect(adminPass).toHaveValue("");
    await expect(adminPass).toHaveAttribute("type", "password");

    // Verify browser autofill & third-party password-manager suppression attributes on shared-computer inputs
    for (const [locator, expectedAc] of [
      [empId, "one-time-code"],
      [empPass, "new-password"],
      [adminEmail, "one-time-code"],
      [adminPass, "new-password"],
    ] as const) {
      await expect(locator).toHaveAttribute("autocomplete", expectedAc);
      await expect(locator).toHaveAttribute("data-1p-ignore", "true");
      await expect(locator).toHaveAttribute("data-lpignore", "true");
      await expect(locator).toHaveAttribute("data-bwignore", "true");
      await expect(locator).toHaveAttribute("data-form-type", "other");
    }

    // Check /terminal autofill suppression attributes & empty initial state as well
    await page.goto("/terminal");
    const kioskId = page.locator("#kiosk-employee-id");
    const kioskPin = page.locator("#kiosk-pin");
    await expect(kioskId).toHaveValue("");
    await expect(kioskPin).toHaveValue("");
    await expect(kioskId).toHaveAttribute("autocomplete", "one-time-code");
    await expect(kioskPin).toHaveAttribute("autocomplete", "new-password");
    await expect(kioskPin).toHaveAttribute("data-1p-ignore", "true");

    // Back on /: failed Admin Sign-In must not leak credentials to Employee Portal or persist across switch/reload
    await page.goto("/");
    await adminEmail.fill("admin@horizon.example.com");
    await adminPass.fill("WrongAdmin!999");
    await page.getByRole("button", { name: "Sign In", exact: true }).click();
    await expect(page.getByText(/invalid/i)).toBeVisible();

    // Switching to Employee Portal clears stale admin attempt and reveals zero admin data in employee fields
    await page.getByRole("button", { name: "Employee Portal", exact: true }).click();
    await expect(empId).toHaveValue("");
    await expect(empPass).toHaveValue("");
    await expect(empPass).toHaveAttribute("type", "password");

    // Switching back to Admin Sign-In finds empty inputs (previous failed attempt cleared on switch)
    await page.getByRole("button", { name: "Admin Sign-In", exact: true }).click();
    await expect(adminEmail).toHaveValue("");
    await expect(adminPass).toHaveValue("");

    // Failed Employee attendance attempt -> switch on mobile viewport (390x844) -> Admin Sign-In stays clean
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "Employee", exact: true }).click();
    await empId.fill("RST-001");
    await empPass.fill("BadEmp!123");
    await page.getByLabel("1. Assigned Shift").selectOption({ index: 1 });
    await page.getByRole("button", { name: "Check In" }).click();
    await expect(page.getByText(/invalid.*password|invalid.*credentials/i)).toBeVisible();

    await page.getByRole("button", { name: "Admin", exact: true }).click();
    await expect(adminEmail).toHaveValue("");
    await expect(adminPass).toHaveValue("");
    await page.getByRole("button", { name: "Employee", exact: true }).click();
    await expect(empId).toHaveValue("");
    await expect(empPass).toHaveValue("");

    // Page reload never restores credentials and storage/cookies never contain raw email or passwords
    await page.reload();
    await expect(empId).toHaveValue("");
    await expect(empPass).toHaveValue("");
    await expect(adminEmail).toHaveValue("");
    await expect(adminPass).toHaveValue("");

    const leakedInStorage = await page.evaluate(() => {
      const dump =
        JSON.stringify(window.localStorage) +
        JSON.stringify(window.sessionStorage) +
        document.cookie;
      return {
        hasAdminEmail: dump.includes("admin@horizon.example.com"),
        hasAdminPass: dump.includes("HorizonAdmin!2026"),
        hasEmpPass: dump.includes("ResetPass!2026"),
        hasEmpId: dump.includes("RST-001"),
      };
    });
    expect(leakedInStorage).toEqual({
      hasAdminEmail: false,
      hasAdminPass: false,
      hasEmpPass: false,
      hasEmpId: false,
    });

    // Successful Admin Sign-In -> navigate back to /: Employee Portal & Admin Sign-In still open empty
    await page.setViewportSize({ width: 1280, height: 800 });
    await adminEmail.fill("admin@horizon.example.com");
    await adminPass.fill("HorizonAdmin!2026");
    await page.getByRole("button", { name: "Sign In", exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard/);

    await page.goto("/");
    await expect(portalRegion.getByTestId("portal-organization-heading")).toHaveText(
      "Grand Horizon Hotel"
    );
    await expect(empId).toHaveValue("");
    await expect(empPass).toHaveValue("");
    await expect(adminEmail).toHaveValue("");
    await expect(adminPass).toHaveValue("");

    // Verify Employee Check-In / Check-Out still works manually on the same page
    await page.getByLabel("1. Assigned Shift").selectOption({ index: 1 });
    await empId.fill("RST-001");
    await empPass.fill("ResetPass!2026");
    await page.getByRole("button", { name: "Check In" }).click();
    await expect(page.getByText("Check-in recorded for Selam Bekele")).toBeVisible();
    await expect(empId).toHaveValue("");
    await expect(empPass).toHaveValue("");
  });
});
