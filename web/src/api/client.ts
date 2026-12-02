import { useCallback, useEffect, useState } from 'react';
import { changeCounter, subscribeChanges } from './live';
export class ApiError extends Error {
  constructor(
    public status: number,
    message = `Request failed (${status})`,
    /** Set when the server refused because the user's role lacks this permission (the session itself is fine). */
    public permission?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}
const inFlight = new Map<string, Promise<unknown>>();
export function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  if (
    Object.keys(init).some((key) => key !== 'method') ||
    (init.method ?? 'GET').toUpperCase() !== 'GET'
  ) {
    return request<T>(path, init);
  }
  const key = JSON.stringify([path, localStorage.getItem('hq-token'), localStorage.getItem('hq-run-key'), changeCounter]);
  const existing = inFlight.get(key);
  if (existing) return existing as Promise<T>;
  const promise = request<T>(path, init);
  inFlight.set(key, promise);
  void promise.then(
    () => {
      if (inFlight.get(key) === promise) inFlight.delete(key);
    },
    () => {
      if (inFlight.get(key) === promise) inFlight.delete(key);
    },
  );
  return promise;
}
async function request<T>(path: string, init: RequestInit): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('X-HQ-Token', localStorage.getItem('hq-token') ?? '');
  if (path === '/api/runs' || path.startsWith('/api/runs/') || path.startsWith('/api/approvals')) headers.set('X-HQ-Run-Key', localStorage.getItem('hq-run-key') ?? '');
  if ((init.method ?? 'GET').toUpperCase() !== 'GET')
    headers.set('Content-Type', 'application/json');
  const response = await fetch(path, { ...init, headers });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      error?: string;
      permission?: string;
    } | null;
    const error = new ApiError(response.status, body?.error, body?.permission || undefined);
    // A 403 naming a permission means "your role can't do this", not "you're signed out", so it doesn't send you to sign-in.
    if (response.status === 403 && !error.permission && !path.startsWith('/api/runs') && !path.startsWith('/api/approvals')) window.dispatchEvent(new Event('hq-forbidden'));
    throw error;
  }
  return response.json() as Promise<T>;
}
export function useApi<T>(
  path: string | null,
  {
    live = true,
    snapshot,
  }: {
    live?: boolean;
    /** Also reload on the 30 s Proxmox ("infra") or 9router ("router") refresh. */
    snapshot?: 'infra' | 'router';
  } = {},
): {
  data: T | null;
  error: ApiError | null;
  loading: boolean;
  reload(): void;
} {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [loading, setLoading] = useState(false);
  const [revision, setRevision] = useState(0);
  const reload = useCallback(() => setRevision((n) => n + 1), []);
  useEffect(() => {
    setData(null);
    setError(null);
    setLoading(false);
  }, [path]);
  useEffect(() => {
    if (!path) return;
    let active = true;
    setLoading(true);
    api<T>(path)
      .then((value) => {
        if (active) {
          setData(value);
          setError(null);
        }
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof ApiError ? err : new ApiError(0, String(err)));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [path, revision]);
  useEffect(() => (path && live ? subscribeChanges(reload, snapshot) : undefined), [path, live, reload, snapshot]);
  return { data, error, loading, reload };
}

import type { Run, RunOptions, RunRequest, RunVerdict } from './types';
const runPath = (id: string) => `/api/runs/${encodeURIComponent(id)}`;
const post = <T>(path: string, body: unknown = {}) => api<T>(path, { method: 'POST', body: JSON.stringify(body) });
export const runOptions = () => api<RunOptions>('/api/runs/options');
export const prepareRun = (body: RunRequest) => post<{ verdict: RunVerdict; nonce: string | null; expires_at: number | null }>('/api/runs/prepare', body);
export const startRun = (body: RunRequest & { nonce: string }) => post<Run>('/api/runs', body);
export const listRuns = () => api<Run[]>('/api/runs');
export const getRun = (id: string) => api<Run>(runPath(id));
export const runOutput = (id: string) => api<string[]>(`${runPath(id)}/output`);
export const stopRun = (id: string) => post<unknown>(`${runPath(id)}/stop`);
export const runDiff = (id: string) => api<{ diff: string; truncated: boolean; branch: string | null; commit: string | null }>(`${runPath(id)}/diff`);
export const mergeRun = (id: string, commit: string) => post<{ merge_state: string }>(`${runPath(id)}/merge`, { commit });
export const discardRun = (id: string) => post<unknown>(`${runPath(id)}/discard`);

export const answerApproval = (id: string, decision: string, note: string) => post<unknown>(`/api/approvals/${encodeURIComponent(id)}`, { decision, note });
export const prepareMessage = (id: string, text: string) => post<{ nonce: string }>(`${runPath(id)}/message/prepare`, { text });
export const sendMessage = (id: string, text: string, nonce: string) => post<unknown>(`${runPath(id)}/message`, { text, nonce });
