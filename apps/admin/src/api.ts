const BASE = '/v1';

export function getToken(): string | null {
  return localStorage.getItem('sh_token');
}

export function setToken(token: string | null): void {
  if (token) localStorage.setItem('sh_token', token);
  else localStorage.removeItem('sh_token');
}

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = { 'content-type': 'application/json', ...(options.headers as Record<string, string>) };
  const token = getToken();
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(`${BASE}${path}`, { ...options, headers });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message = (body as { message?: string }).message ?? `HTTP ${res.status}`;
    if (res.status === 401) setToken(null);
    throw new ApiError(res.status, message);
  }
  return body as T;
}
