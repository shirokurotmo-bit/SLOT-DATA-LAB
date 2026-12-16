export type Session = {
  access_token: string;
  refresh_token: string;
  expires_in?: number;
  expires_at?: number;
  user: { id: string; email?: string };
};

const endpoint = process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/$/, "");
const publicKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const sessionKey = "slot-data-lab-session";

export const supabaseConfigured = Boolean(endpoint && publicKey);

export function readSession(): Session | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(sessionKey);
    return raw ? (JSON.parse(raw) as Session) : null;
  } catch {
    window.localStorage.removeItem(sessionKey);
    return null;
  }
}

export function saveSession(session: Session | null) {
  if (typeof window === "undefined") return;
  if (session) window.localStorage.setItem(sessionKey, JSON.stringify(session));
  else window.localStorage.removeItem(sessionKey);
}

function currentToken(session: Session) {
  const current = readSession();
  return current?.user.id === session.user.id ? current.access_token : session.access_token;
}

async function request<T>(
  path: string,
  init: RequestInit = {},
  token?: string,
): Promise<T> {
  if (!endpoint || !publicKey) {
    throw new Error("Supabaseの接続情報が未設定です。.env.localを確認してください。");
  }
  const headers = {
    apikey: publicKey,
    Authorization: `Bearer ${token ?? publicKey}`,
    "Content-Type": "application/json",
    ...(init.headers ?? {}),
  };
  let response = await fetch(`${endpoint}${path}`, {
    ...init,
    headers,
  });
  if (response.status === 401 && token) {
    const stored = readSession();
    if (stored?.access_token === token && stored.refresh_token) {
      const refreshed = await fetch(`${endpoint}/auth/v1/token?grant_type=refresh_token`, {
        method: "POST",
        headers: { apikey: publicKey, "Content-Type": "application/json" },
        body: JSON.stringify({ refresh_token: stored.refresh_token }),
      });
      if (!refreshed.ok) {
        const detail = await refreshed.text();
        saveSession(null);
        throw new Error(detail || "セッションを更新できません。再度ログインしてください。");
      }
      const next = await refreshed.json() as Session;
      next.expires_at = Math.floor(Date.now() / 1000) + (next.expires_in ?? 3600);
      saveSession(next);
      response = await fetch(`${endpoint}${path}`, {
        ...init,
        headers: { ...headers, Authorization: `Bearer ${next.access_token}` },
      });
    }
  }
  if (!response.ok) {
    const body = await response.text();
    let message = body;
    try {
      const parsed = JSON.parse(body) as { message?: string; msg?: string; hint?: string };
      message = [parsed.message ?? parsed.msg, parsed.hint].filter(Boolean).join(" ");
    } catch {
      // Keep the response body as a useful error when it is not JSON.
    }
    throw new Error(message || `Supabase request failed (${response.status})`);
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

export async function signIn(email: string, password: string): Promise<Session> {
  const session = await request<Session>("/auth/v1/token?grant_type=password", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });
  session.expires_at = Math.floor(Date.now() / 1000) + (session.expires_in ?? 3600);
  saveSession(session);
  return session;
}

export async function signOut(session: Session) {
  try {
    await request("/auth/v1/logout", { method: "POST" }, currentToken(session));
  } finally {
    saveSession(null);
  }
}

export async function selectRows<T>(
  table: string,
  session: Session,
  query = "select=*",
): Promise<T[]> {
  return request<T[]>(
    `/rest/v1/${table}?${query}`,
    { headers: { Accept: "application/json" } },
    currentToken(session),
  );
}

export async function insertRows<T>(
  table: string,
  values: unknown | unknown[],
  session: Session,
): Promise<T[]> {
  return request<T[]>(`/rest/v1/${table}`, {
    method: "POST",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify(values),
  }, currentToken(session));
}

export async function updateRows<T>(
  table: string,
  filter: string,
  values: unknown,
  session: Session,
): Promise<T[]> {
  return request<T[]>(`/rest/v1/${table}?${filter}`, {
    method: "PATCH",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify(values),
  }, currentToken(session));
}

export async function deleteRows(
  table: string,
  filter: string,
  session: Session,
): Promise<void> {
  await request(`/rest/v1/${table}?${filter}`, {
    method: "DELETE",
    headers: { Prefer: "return=minimal" },
  }, currentToken(session));
}
