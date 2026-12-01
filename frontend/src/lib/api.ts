const API_BASE =
  process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000/api/v1";

export class ApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function getStoredTokens() {
  if (typeof window === "undefined") return { access: null, refresh: null };
  return {
    access: localStorage.getItem("noram_access_token"),
    refresh: localStorage.getItem("noram_refresh_token"),
  };
}

export function setStoredTokens(access: string, refresh: string) {
  localStorage.setItem("noram_access_token", access);
  localStorage.setItem("noram_refresh_token", refresh);
}

export const AUTH_CLEARED_EVENT = "noram:auth-cleared";

function notifyAuthCleared(reason = "refresh_failed") {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent(AUTH_CLEARED_EVENT, { detail: { reason } })
  );
}

export function clearStoredTokens() {
  if (typeof window === "undefined") return;
  localStorage.removeItem("noram_access_token");
  localStorage.removeItem("noram_refresh_token");
  sessionStorage.removeItem("noram_user_profile");
}

let activeRefreshPromise: Promise<string | null> | null = null;

async function tryRefresh(): Promise<string | null> {
  if (activeRefreshPromise) {
    return activeRefreshPromise;
  }
  const { refresh } = getStoredTokens();
  if (!refresh) return null;

  const attemptedRefresh = refresh;
  activeRefreshPromise = (async () => {
    try {
      const res = await fetch(`${API_BASE}/auth/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refresh_token: attemptedRefresh }),
      });
      if (!res.ok) {
        // Only clear credentials and notify listeners if a newer login has not replaced this refresh token.
        if (getStoredTokens().refresh === attemptedRefresh) {
          clearStoredTokens();
          notifyAuthCleared("refresh_rejected");
        }
        return null;
      }
      const data = await res.json();
      // Guard against resurrecting a session if the user logged out or switched accounts while refresh was in flight.
      if (getStoredTokens().refresh !== attemptedRefresh) {
        return null;
      }
      setStoredTokens(data.access_token, data.refresh_token);
      return data.access_token as string;
    } catch {
      return null;
    } finally {
      activeRefreshPromise = null;
    }
  })();

  return activeRefreshPromise;
}

async function fetchWithAuth(
  path: string,
  options: RequestInit & { skipAuth?: boolean; terminalToken?: string } = {}
): Promise<Response> {
  const { skipAuth, terminalToken, headers, ...rest } = options;
  const reqHeaders = new Headers(headers);

  if (!(rest.body instanceof FormData) && !reqHeaders.has("Content-Type") && rest.body !== undefined) {
    reqHeaders.set("Content-Type", "application/json");
  } else if (!(rest.body instanceof FormData) && !reqHeaders.has("Content-Type") && !terminalToken) {
    reqHeaders.set("Content-Type", "application/json");
  }

  let sentAccess: string | null = null;
  if (terminalToken) {
    reqHeaders.set("X-Terminal-Token", terminalToken);
  } else if (!skipAuth) {
    const { access } = getStoredTokens();
    if (access) {
      sentAccess = access;
      reqHeaders.set("Authorization", `Bearer ${access}`);
    }
  }

  let res = await fetch(`${API_BASE}${path}`, {
    ...rest,
    headers: reqHeaders,
  });

  if (res.status === 401 && !skipAuth && !terminalToken) {
    // Do not refresh or clear credentials if a newer login/logout already replaced the token sent with this request.
    if (sentAccess && getStoredTokens().access !== sentAccess) {
      return res;
    }
    const hadRefresh = Boolean(getStoredTokens().refresh);
    const newAccess = await tryRefresh();
    if (newAccess) {
      reqHeaders.set("Authorization", `Bearer ${newAccess}`);
      res = await fetch(`${API_BASE}${path}`, {
        ...rest,
        headers: reqHeaders,
      });
    } else if (!hadRefresh && sentAccess && getStoredTokens().access === sentAccess) {
      // Stale access token with no refresh token remaining
      clearStoredTokens();
      notifyAuthCleared("missing_refresh_token");
    }
  }

  return res;
}

export async function apiFetch<T>(
  path: string,
  options: RequestInit & { skipAuth?: boolean; terminalToken?: string } = {}
): Promise<T> {
  const res = await fetchWithAuth(path, options);

  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    let code: string | undefined;
    try {
      const errData = await res.json();
      message = errData.detail || message;
      code = errData.code;
    } catch {
      // ignore parse error
    }
    throw new ApiError(message, res.status, code);
  }

  if (res.status === 204) {
    return undefined as T;
  }
  return res.json() as Promise<T>;
}

export async function apiDownload(path: string, filename: string): Promise<void> {
  const res = await fetchWithAuth(path);
  if (!res.ok) {
    throw new ApiError("Failed to download file", res.status);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
