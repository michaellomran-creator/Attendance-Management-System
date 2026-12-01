import { defineConfig, devices } from "@playwright/test";
import path from "path";

const backendPython = path.resolve(
  __dirname,
  "../backend/.venv/Scripts/python.exe"
);
const backendBootstrap = path.resolve(
  __dirname,
  "../backend/tests/e2e_bootstrap.py"
);

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  use: {
    baseURL: "http://127.0.0.1:3010",
    trace: "on-first-retry",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  webServer: [
    {
      command: `"${backendPython}" "${backendBootstrap}"`,
      url: "http://127.0.0.1:8010/health",
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: "npm run dev -- --port 3010 --hostname 127.0.0.1",
      url: "http://127.0.0.1:3010",
      reuseExistingServer: false,
      timeout: 60_000,
      env: {
        NEXT_PUBLIC_API_URL: "http://127.0.0.1:8010/api/v1",
      },
    },
  ],
});
