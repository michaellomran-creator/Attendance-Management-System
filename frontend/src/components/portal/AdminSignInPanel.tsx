"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, Lock, Mail, ShieldCheck } from "lucide-react";
import { useAuth } from "@/lib/auth-context";
import { AUTH_CLEARED_EVENT, ApiError } from "@/lib/api";

interface AdminSignInPanelProps {
  isExpanded: boolean;
  isCompressed: boolean;
  onActivate: () => void;
}

export const AdminSignInPanel = React.memo(function AdminSignInPanel({
  isExpanded,
  isCompressed,
  onActivate,
}: AdminSignInPanelProps) {
  const { login } = useAuth();
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const formRef = useRef<HTMLFormElement | null>(null);
  const wasExpandedRef = useRef(isExpanded);

  const resetForm = useCallback(() => {
    setEmail("");
    setPassword("");
    setError(null);
    setSubmitting(false);
    formRef.current?.reset();
  }, []);

  useEffect(() => {
    formRef.current?.reset();
    const handlePageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        resetForm();
      }
    };
    const handleAuthCleared = () => {
      resetForm();
    };
    window.addEventListener("pageshow", handlePageShow);
    window.addEventListener(AUTH_CLEARED_EVENT, handleAuthCleared);
    return () => {
      window.removeEventListener("pageshow", handlePageShow);
      window.removeEventListener(AUTH_CLEARED_EVENT, handleAuthCleared);
    };
  }, [resetForm]);

  useEffect(() => {
    if (wasExpandedRef.current && !isExpanded) {
      Promise.resolve().then(() => {
        resetForm();
      });
    }
    wasExpandedRef.current = isExpanded;
  }, [isExpanded, resetForm]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    onActivate();
    setError(null);
    setSubmitting(true);
    try {
      const profile = await login(email, password);
      resetForm();
      if (profile.is_platform_admin) {
        router.push("/platform");
      } else {
        router.push("/dashboard");
      }
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : "Unable to sign in. Please try again."
      );
    } finally {
      setSubmitting(false);
    }
  };

  if (isCompressed) {
    return (
      <div
        onClick={onActivate}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onActivate();
          }
        }}
        className="h-full w-full bg-[#F4F1EA] text-[#132425] p-6 flex flex-col items-center justify-center text-center cursor-pointer transition-colors hover:bg-[#ECE7DC] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#0E3A38]"
      >
        <div className="w-12 h-12 rounded-xl bg-white border border-[#D5CDBD] text-[#0E3A38] flex items-center justify-center mb-4 shadow-xs">
          <ShieldCheck className="w-6 h-6" />
        </div>
        <span className="text-[11px] font-semibold uppercase tracking-widest text-[#546A6B] mb-1">
          Management
        </span>
        <h2 className="text-lg font-bold tracking-tight text-[#0E3A38] mb-2">
          Admin Sign-In
        </h2>
        <p className="text-xs text-[#546A6B] max-w-[180px] mb-5 leading-relaxed">
          Organization Admin, HR, Supervisor, or Platform console.
        </p>
        <span className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#0E3A38] text-white text-xs font-semibold">
          Sign In
          <ArrowRight className="w-3.5 h-3.5" />
        </span>
      </div>
    );
  }

  return (
    <div
      onClick={onActivate}
      className="h-full w-full bg-[#F4F1EA] text-[#132425] p-6 sm:p-8 lg:p-10 flex flex-col justify-center"
    >
      <div
        className={`w-full mx-auto transition-[max-width] duration-300 ease-out ${
          isExpanded ? "max-w-lg" : "max-w-md"
        }`}
      >
        <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#E8E2D6] border border-[#D5CDBD] text-[#0E3A38] text-xs font-medium mb-5">
          <ShieldCheck className="w-3.5 h-3.5" />
          Administration & Operations
        </div>

        <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-[#0E3A38] mb-2">
          Administrator Sign-In
        </h2>
        <p className="text-sm text-[#546A6B] mb-6 leading-relaxed">
          Sign in with your account credentials. Your role and organization workspace are
          resolved automatically.
        </p>

        <div
          onClick={(e) => e.stopPropagation()}
          className="bg-white rounded-xl border border-[#D5CDBD] p-6 sm:p-7 shadow-sm space-y-4"
        >
          {error && (
            <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800">
              {error}
            </div>
          )}

          <form ref={formRef} autoComplete="off" onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label
                htmlFor="admin-email-input"
                className="block text-xs font-medium text-[#0E3A38] mb-1.5"
              >
                Email address
              </label>
              <div className="relative">
                <Mail className="w-4 h-4 text-[#546A6B] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="admin-email-input"
                  name="admin_signin_identifier"
                  type="email"
                  required
                  autoComplete="one-time-code"
                  data-1p-ignore="true"
                  data-lpignore="true"
                  data-bwignore="true"
                  data-form-type="other"
                  value={email}
                  onFocus={onActivate}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@organization.com"
                  className="w-full pl-9 pr-3 py-2.5 text-sm rounded-lg border border-[#D5CDBD] bg-[#FAF9F6] text-[#132425] focus:outline-none focus:border-[#0E3A38]"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="admin-password-input"
                className="block text-xs font-medium text-[#0E3A38] mb-1.5"
              >
                Password
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-[#546A6B] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="admin-password-input"
                  name="admin_signin_secret"
                  type="password"
                  required
                  autoComplete="new-password"
                  data-1p-ignore="true"
                  data-lpignore="true"
                  data-bwignore="true"
                  data-form-type="other"
                  value={password}
                  onFocus={onActivate}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full pl-9 pr-3 py-2.5 text-sm rounded-lg border border-[#D5CDBD] bg-[#FAF9F6] text-[#132425] focus:outline-none focus:border-[#0E3A38]"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="w-full py-2.5 px-4 rounded-lg bg-[#FFD400] text-[#0E3A38] font-semibold text-sm hover:bg-[#E6BF00] disabled:opacity-60 transition-colors cursor-pointer"
            >
              {submitting ? "Signing in..." : "Sign In"}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
});
