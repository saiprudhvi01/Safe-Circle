const ENV_API_BASE = import.meta.env.VITE_API_URL || '/api';

const ACCESS_KEY = 'sc_access_token';
const REFRESH_KEY = 'sc_refresh_token';
const OFFLINE_QUEUE_KEY = 'sc_offline_queue';
const SERVER_URL_KEY = 'sc_server_url';
const GROQ_KEY_STORAGE = 'sc_groq_api_key';
const GROQ_MODEL_STORAGE = 'sc_groq_model';

export function getCustomGroqKey(): string {
  try {
    return (localStorage.getItem(GROQ_KEY_STORAGE) || '').trim();
  } catch {
    return '';
  }
}

export function setCustomGroqKey(key: string): void {
  const clean = key.trim();
  if (!clean) localStorage.removeItem(GROQ_KEY_STORAGE);
  else localStorage.setItem(GROQ_KEY_STORAGE, clean);
}

export function getCustomGroqModel(): string {
  try {
    return (localStorage.getItem(GROQ_MODEL_STORAGE) || '').trim() || 'openai/gpt-oss-20b';
  } catch {
    return 'openai/gpt-oss-20b';
  }
}

export function setCustomGroqModel(model: string): void {
  const clean = model.trim();
  if (!clean) localStorage.removeItem(GROQ_MODEL_STORAGE);
  else localStorage.setItem(GROQ_MODEL_STORAGE, clean);
}

export function getCustomServerUrl(): string {
  try {
    const saved = (localStorage.getItem(SERVER_URL_KEY) || '').trim().replace(/\/+$/, '');
    // Ignore stale private LAN overrides when the APK was built against a public HTTPS server
    if (saved && /^http:\/\/(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(saved) && ENV_API_BASE.startsWith('https://')) {
      localStorage.removeItem(SERVER_URL_KEY);
      return '';
    }
    return saved;
  } catch {
    return '';
  }
}

export function setCustomServerUrl(url: string): void {
  const clean = url.trim().replace(/\/+$/, '');
  if (!clean) localStorage.removeItem(SERVER_URL_KEY);
  else localStorage.setItem(SERVER_URL_KEY, clean);
}

export function getApiBase(): string {
  const custom = getCustomServerUrl();
  if (custom) return `${custom}/api`;
  return ENV_API_BASE;
}

export function getAccessToken(): string | null {
  return localStorage.getItem(ACCESS_KEY);
}

export function getRefreshToken(): string | null {
  return localStorage.getItem(REFRESH_KEY);
}

export function setTokens(accessToken: string, refreshToken: string): void {
  localStorage.setItem(ACCESS_KEY, accessToken);
  localStorage.setItem(REFRESH_KEY, refreshToken);
}

export function clearTokens(): void {
  localStorage.removeItem(ACCESS_KEY);
  localStorage.removeItem(REFRESH_KEY);
}

export function resolveApiAssetUrl(pathOrUrl?: string | null): string | null {
  if (!pathOrUrl) return null;
  if (pathOrUrl.startsWith('http')) return pathOrUrl;
  const apiBase = getApiBase();
  const baseOrigin = apiBase.startsWith('http') ? new URL(apiBase).origin : '';
  return `${baseOrigin}${pathOrUrl}`;
}

interface OfflineItem {
  id: string;
  path: string;
  body: unknown;
  createdAt: string;
}

export function enqueueOfflineAction(path: string, body: unknown): void {
  const existing = getOfflineQueue();
  existing.push({
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    path,
    body,
    createdAt: new Date().toISOString(),
  });
  localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(existing.slice(-30)));
}

export function getOfflineQueue(): OfflineItem[] {
  try {
    return JSON.parse(localStorage.getItem(OFFLINE_QUEUE_KEY) || '[]');
  } catch {
    return [];
  }
}

export async function flushOfflineQueue(): Promise<number> {
  const queue = getOfflineQueue();
  if (queue.length === 0 || !navigator.onLine) return 0;

  const remaining: OfflineItem[] = [];
  let flushed = 0;

  for (const item of queue) {
    try {
      await apiFetch(item.path, { method: 'POST', body: JSON.stringify(item.body) });
      flushed++;
    } catch {
      remaining.push(item);
    }
  }

  localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(remaining));
  return flushed;
}

async function tryRefreshToken(): Promise<boolean> {
  const refreshToken = getRefreshToken();
  if (!refreshToken) return false;

  try {
    const res = await fetch(`${getApiBase()}/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken }),
    });
    if (!res.ok) {
      clearTokens();
      return false;
    }
    const data = await res.json();
    setTokens(data.accessToken, data.refreshToken);
    return true;
  } catch {
    return false;
  }
}

export class ApiError extends Error {
  status: number;
  data: unknown;
  constructor(message: string, status: number, data?: unknown) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

export async function checkServerHealth(customOrigin?: string): Promise<{ ok: boolean; latencyMs?: number; url: string; error?: string }> {
  const apiBase = customOrigin ? `${customOrigin.trim().replace(/\/+$/, '')}/api` : getApiBase();
  const url = `${apiBase}/health`;
  const started = performance.now();
  const ctrl = new AbortController();
  // Generous 45s timeout handles Render Free Tier cold-start wake-ups (30-50s after idle)
  const timer = window.setTimeout(() => ctrl.abort(), 45000);
  try {
    const res = await fetch(url, { signal: ctrl.signal, cache: 'no-store' });
    if (!res.ok) return { ok: false, url: apiBase, error: `HTTP ${res.status}` };
    return { ok: true, url: apiBase, latencyMs: Math.round(performance.now() - started) };
  } catch (err) {
    const aborted = err instanceof DOMException && err.name === 'AbortError';
    return {
      ok: false,
      url: apiBase,
      error: aborted ? 'Timed out (45s)' : 'Unreachable',
    };
  } finally {
    window.clearTimeout(timer);
  }
}

export async function apiFetch<T = unknown>(
  path: string,
  options: RequestInit = {},
  retry = true
): Promise<T> {
  const token = getAccessToken();
  const isFormData = options.body instanceof FormData;
  const apiBase = getApiBase();

  const headers: Record<string, string> = {
    ...(isFormData ? {} : { 'Content-Type': 'application/json' }),
    ...(options.headers as Record<string, string> | undefined),
  };

  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const userGroqKey = getCustomGroqKey();
  if (userGroqKey) {
    headers['x-groq-api-key'] = userGroqKey;
    headers['x-groq-model'] = getCustomGroqModel();
  }

  // Enforce a 45s timeout so Render free-tier cold starts succeed cleanly without hanging forever
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), 45000);

  let res: Response;
  try {
    res = await fetch(`${apiBase}${path}`, {
      ...options,
      headers,
      signal: options.signal ?? ctrl.signal,
    });
  } catch (err) {
    const isTimeout = err instanceof DOMException && err.name === 'AbortError';
    const targetHint = apiBase.startsWith('http') ? new URL(apiBase).origin : window.location.origin;
    throw new ApiError(
      isTimeout
        ? `Request timed out reaching ${targetHint}. Check your internet connection or update Server URL.`
        : `Cannot connect to ${targetHint}. Make sure your phone is online and the server URL is reachable.`,
      0
    );
  } finally {
    window.clearTimeout(timer);
  }

  if (res.status === 401 && retry && !path.includes('/auth/login') && !path.includes('/auth/refresh')) {
    const refreshed = await tryRefreshToken();
    if (refreshed) {
      return apiFetch<T>(path, options, false);
    }
  }

  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await res.json() : await res.text();

  if (!res.ok) {
    const msg =
      typeof data === 'object' && data !== null && 'error' in data
        ? String((data as { error: unknown }).error)
        : `Request failed (${res.status})`;
    throw new ApiError(msg, res.status, data);
  }

  return data as T;
}
