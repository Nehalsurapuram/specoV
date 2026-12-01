"use client";

import { useEffect, useState } from "react";
import { api, ApiError } from "@/lib/api";

export interface FetchState<T> {
  data: T | null;
  error: { message: string; status: number; permission?: string } | null;
  loading: boolean;
  reload: () => void;
}

export function useFetch<T>(url: string | null): FetchState<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<FetchState<T>["error"]>(null);
  const [loading, setLoading] = useState(false);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!url) return;
    let live = true;
    setLoading(true);
    api<T>(url)
      .then((d) => {
        if (!live) return;
        setData(d);
        setError(null);
      })
      .catch((e: unknown) => {
        if (!live) return;
        const permission = e instanceof ApiError && typeof e.body.permission === "string" ? e.body.permission : undefined;
        setError({ message: e instanceof Error ? e.message : "Failed", status: e instanceof ApiError ? e.status : 0, permission });
      })
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [url, tick]);
  return { data, error, loading, reload: () => setTick((t) => t + 1) };
}

export function ErrorNote({ error }: { error: FetchState<unknown>["error"] }) {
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
