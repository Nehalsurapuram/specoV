"use client";

import { useEffect, useState } from "react";
import { api, ApiError } from "@/lib/api";

export interface FetchError {
  message: string;
  status: number;
  permission?: string;
}

export interface FetchState<T> {
  data: T | null;
  error: FetchError | null;
  reload: () => void;
}

/** Minimal client fetch hook; results are keyed by URL so stale responses are ignored. */
export function useFetch<T>(url: string | null): FetchState<T> {
  const [result, setResult] = useState<{ url: string; data: T | null; error: FetchError | null } | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!url) return;
    let live = true;
    api<T>(url)
      .then((data) => live && setResult({ url, data, error: null }))
      .catch((e: unknown) => {
        if (!live) return;
        const permission = e instanceof ApiError && typeof e.body.permission === "string" ? e.body.permission : undefined;
        setResult({
          url,
          data: null,
          error: { message: e instanceof Error ? e.message : "Failed", status: e instanceof ApiError ? e.status : 0, permission },
        });
      });
    return () => {
      live = false;
    };
  }, [url, tick]);
  // Keep showing the previous data while a new URL loads (avoids table flicker).
  return { data: result?.data ?? null, error: result?.url === url ? result.error : null, reload: () => setTick((t) => t + 1) };
}

export function ErrorNote({ error }: { error: FetchError | null }) {
  if (!error) return null;
  return (
    <div className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-900 dark:border-red-900 dark:bg-red-950/50 dark:text-red-200">
      {error.status === 403 ? (
        <>
          Permission denied{error.permission ? <> — requires <code>{error.permission}</code></> : null}. {error.message}
        </>
      ) : (
        error.message
      )}
    </div>
  );
}
