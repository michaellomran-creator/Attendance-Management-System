"use client";

import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AUTH_CLEARED_EVENT,
  apiFetch,
  clearStoredTokens,
  getStoredTokens,
  setStoredTokens,
} from "@/lib/api";

export interface UserProfile {
  id: string;
  email: string;
  full_name: string;
  organization_id: string | null;
  organization_name: string | null;
  organization_timezone: string | null;
  is_platform_admin: boolean;
  roles: string[];
  permissions: string[];
  assigned_department_ids: string[];
  employee_id: string | null;
  employee_code: string | null;
  must_change_password: boolean;
}

const PROFILE_CACHE_KEY = "noram_user_profile";
const UNREAD_CACHE_TTL_MS = 60_000;

function readCachedProfile(): UserProfile | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = sessionStorage.getItem(PROFILE_CACHE_KEY);
    return raw ? (JSON.parse(raw) as UserProfile) : null;
  } catch {
    return null;
  }
}

function writeCachedProfile(profile: UserProfile | null) {
  if (typeof window === "undefined") return;
  try {
    if (profile) {
      sessionStorage.setItem(PROFILE_CACHE_KEY, JSON.stringify(profile));
    } else {
      sessionStorage.removeItem(PROFILE_CACHE_KEY);
    }
  } catch {
    // Ignore storage quota errors
  }
}

interface AuthContextValue {
  user: UserProfile | null;
  loading: boolean;
  unreadNotifications: number;
  refreshUnreadNotifications: (force?: boolean) => Promise<void>;
  login: (email: string, password: string) => Promise<UserProfile>;
  logout: () => Promise<void>;
  hasPermission: (perm: string) => boolean;
  refreshProfile: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const [user, setUser] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [unreadNotifications, setUnreadNotifications] = useState(0);
  const unreadFetchedAtRef = useRef<{ userId: string; ts: number } | null>(null);
  // Monotonic generation counter prevents stale async /auth/me responses from overwriting newer login/logout/switch state.
  const authEpochRef = useRef(0);
  const lastKnownAccessRef = useRef<string | null>(null);

  const resetClientAuthState = useCallback(() => {
    writeCachedProfile(null);
    unreadFetchedAtRef.current = null;
    setUnreadNotifications(0);
    setUser(null);
    setLoading(false);
  }, []);

  const refreshProfile = useCallback(async () => {
    const capturedEpoch = ++authEpochRef.current;
    const { access } = getStoredTokens();
    lastKnownAccessRef.current = access;
    if (!access) {
      resetClientAuthState();
      return;
    }
    try {
      const profile = await apiFetch<UserProfile>("/auth/me");
      if (
        capturedEpoch !== authEpochRef.current ||
        getStoredTokens().access !== access
      ) {
        return;
      }
      lastKnownAccessRef.current = getStoredTokens().access;
      writeCachedProfile(profile);
      setUser(profile);
    } catch {
      if (capturedEpoch !== authEpochRef.current) {
        return;
      }
      if (getStoredTokens().access === access) {
        clearStoredTokens();
        lastKnownAccessRef.current = null;
      }
      if (!getStoredTokens().access) {
        resetClientAuthState();
      }
    } finally {
      if (capturedEpoch === authEpochRef.current) {
        setLoading(false);
      }
    }
  }, [resetClientAuthState]);

  const userId = user?.id ?? null;
  const isPlatformAdmin = user?.is_platform_admin ?? false;

  const refreshUnreadNotifications = useCallback(
    async (force = false) => {
      if (!userId || isPlatformAdmin) {
        setUnreadNotifications(0);
        return;
      }
      const now = Date.now();
      const cached = unreadFetchedAtRef.current;
      if (
        !force &&
        cached &&
        cached.userId === userId &&
        now - cached.ts < UNREAD_CACHE_TTL_MS
      ) {
        return;
      }
      try {
        const items = await apiFetch<{ is_read: boolean }[]>("/notifications");
        unreadFetchedAtRef.current = { userId, ts: Date.now() };
        setUnreadNotifications(items.filter((i) => !i.is_read).length);
      } catch {
        // Ignore transient notification badge errors
      }
    },
    [userId, isPlatformAdmin]
  );

  useEffect(() => {
    let cancelled = false;
    const capturedEpoch = ++authEpochRef.current;
    const { access } = getStoredTokens();
    lastKnownAccessRef.current = access;
    if (!access) {
      writeCachedProfile(null);
      Promise.resolve().then(() => {
        if (!cancelled && capturedEpoch === authEpochRef.current) {
          resetClientAuthState();
        }
      });
      return () => {
        cancelled = true;
      };
    }

    const cached = readCachedProfile();
    if (cached) {
      Promise.resolve().then(() => {
        if (!cancelled && capturedEpoch === authEpochRef.current) {
          setUser(cached);
          setLoading(false);
        }
      });
    }

    (async () => {
      try {
        const profile = await apiFetch<UserProfile>("/auth/me");
        if (
          cancelled ||
          capturedEpoch !== authEpochRef.current ||
          getStoredTokens().access !== access
        ) {
          return;
        }
        lastKnownAccessRef.current = getStoredTokens().access;
        writeCachedProfile(profile);
        setUser(profile);
      } catch {
        if (cancelled || capturedEpoch !== authEpochRef.current) {
          return;
        }
        if (getStoredTokens().access === access) {
          clearStoredTokens();
          lastKnownAccessRef.current = null;
        }
        if (!getStoredTokens().access) {
          resetClientAuthState();
        }
      } finally {
        if (!cancelled && capturedEpoch === authEpochRef.current) {
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [resetClientAuthState]);

  useEffect(() => {
    if (typeof window === "undefined") return;

    const handleStorage = (event: StorageEvent) => {
      if (event.storageArea && event.storageArea !== window.localStorage) {
        return;
      }
      if (
        event.key !== null &&
        event.key !== "noram_access_token" &&
        event.key !== "noram_refresh_token"
      ) {
        return;
      }
      const { access } = getStoredTokens();
      if (!access) {
        authEpochRef.current += 1;
        lastKnownAccessRef.current = null;
        resetClientAuthState();
        return;
      }
      if (access !== lastKnownAccessRef.current) {
        lastKnownAccessRef.current = access;
        writeCachedProfile(null);
        unreadFetchedAtRef.current = null;
        setUnreadNotifications(0);
        void refreshProfile();
      }
    };

    const handleAuthCleared = () => {
      if (getStoredTokens().access) {
        return;
      }
      authEpochRef.current += 1;
      lastKnownAccessRef.current = null;
      resetClientAuthState();
    };

    const handlePageShow = (event: PageTransitionEvent) => {
      const { access } = getStoredTokens();
      if (!access) {
        authEpochRef.current += 1;
        lastKnownAccessRef.current = null;
        resetClientAuthState();
      } else if (access !== lastKnownAccessRef.current || event.persisted) {
        if (access !== lastKnownAccessRef.current) {
          writeCachedProfile(null);
        }
        lastKnownAccessRef.current = access;
        void refreshProfile();
      }
    };

    window.addEventListener("storage", handleStorage);
    window.addEventListener(AUTH_CLEARED_EVENT, handleAuthCleared);
    window.addEventListener("pageshow", handlePageShow);
    return () => {
      window.removeEventListener("storage", handleStorage);
      window.removeEventListener(AUTH_CLEARED_EVENT, handleAuthCleared);
      window.removeEventListener("pageshow", handlePageShow);
    };
  }, [refreshProfile, resetClientAuthState]);

  const login = async (email: string, password: string): Promise<UserProfile> => {
    authEpochRef.current += 1;
    const data = await apiFetch<{
      access_token: string;
      refresh_token: string;
      user: UserProfile;
    }>("/auth/login", {
      method: "POST",
      skipAuth: true,
      body: JSON.stringify({ email, password }),
    });
    authEpochRef.current += 1;
    lastKnownAccessRef.current = data.access_token;
    unreadFetchedAtRef.current = null;
    setUnreadNotifications(0);
    setStoredTokens(data.access_token, data.refresh_token);
    writeCachedProfile(data.user);
    setUser(data.user);
    setLoading(false);
    return data.user;
  };

  const logout = useCallback(async () => {
    authEpochRef.current += 1;
    const { access, refresh } = getStoredTokens();
    lastKnownAccessRef.current = null;
    clearStoredTokens();
    resetClientAuthState();
    try {
      if (refresh || access) {
        await apiFetch("/auth/logout", {
          method: "POST",
          skipAuth: true,
          keepalive: true,
          headers: access ? { Authorization: `Bearer ${access}` } : undefined,
          body: JSON.stringify(refresh ? { refresh_token: refresh } : {}),
        });
      }
    } catch {
      // Ignore network/token errors during logout; local session is already cleared.
    }
    router.replace("/login");
  }, [resetClientAuthState, router]);

  const hasPermission = useCallback(
    (perm: string) => {
      if (!user) return false;
      return user.permissions.includes(perm);
    },
    [user]
  );

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        unreadNotifications,
        refreshUnreadNotifications,
        login,
        logout,
        hasPermission,
        refreshProfile,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used inside AuthProvider");
  }
  return ctx;
}
