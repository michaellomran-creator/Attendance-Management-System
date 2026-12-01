"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { CheckCircle2, X, AlertCircle } from "lucide-react";

/**
 * Manage transient success notifications (auto-dismissed after durationMs)
 * and persistent error messages with timer cleanup and manual dismissal.
 */
export function useAutoDismissNotice(durationMs = 4000) {
  const [notice, setNoticeState] = useState<string | null>(null);
  const [error, setErrorState] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const dismissNotice = useCallback(() => {
    clearTimer();
    setNoticeState(null);
  }, [clearTimer]);

  const dismissError = useCallback(() => {
    setErrorState(null);
  }, []);

  const showNotice = useCallback(
    (msg: string) => {
      clearTimer();
      setErrorState(null);
      setNoticeState(msg);
      timerRef.current = setTimeout(() => {
        setNoticeState(null);
        timerRef.current = null;
      }, durationMs);
    },
    [clearTimer, durationMs]
  );

  const showError = useCallback(
    (msg: string) => {
      clearTimer();
      setNoticeState(null);
      setErrorState(msg);
    },
    [clearTimer]
  );

  useEffect(() => {
    return () => {
      clearTimer();
    };
  }, [clearTimer]);

  return {
    notice,
    error,
    showNotice,
    showError,
    dismissNotice,
    dismissError,
  };
}

export function AlertBanners({
  error,
  notice,
  onDismissError,
  onDismissNotice,
}: {
  error: string | null;
  notice: string | null;
  onDismissError?: () => void;
  onDismissNotice?: () => void;
}) {
  return (
    <>
      {error && (
        <div
          role="alert"
          aria-live="assertive"
          className="mb-4 p-3 rounded-md bg-red-50 border border-red-200 text-xs text-red-800 flex items-start justify-between gap-3"
        >
          <div className="flex items-start gap-2 min-w-0">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
            <span>{error}</span>
          </div>
          {onDismissError && (
            <button
              type="button"
              onClick={onDismissError}
              aria-label="Dismiss error"
              className="shrink-0 p-0.5 rounded text-red-700 hover:bg-red-100 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}

      {notice && (
        <div
          role="status"
          aria-live="polite"
          className="mb-4 p-3 rounded-md bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 flex items-start justify-between gap-3"
        >
          <div className="flex items-start gap-2 min-w-0">
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-700" />
            <span>{notice}</span>
          </div>
          {onDismissNotice && (
            <button
              type="button"
              onClick={onDismissNotice}
              aria-label="Dismiss notification"
              className="shrink-0 p-0.5 rounded text-emerald-800 hover:bg-emerald-100 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}
    </>
  );
}
