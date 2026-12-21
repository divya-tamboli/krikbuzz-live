import type { Fan } from "./types";

const API_BASE = import.meta.env.VITE_API_URL ?? "";

export class ApiError extends Error {
  constructor(message: string, public readonly status: number) {
    super(message);
    this.name = "ApiError";
  }
}

export async function api<T>(
  path: string,
  options: { method?: string; body?: unknown; token?: string | null } = {}
): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    method: options.method ?? "GET",
    headers: {
      ...(options.body === undefined ? {} : { "content-type": "application/json" }),
      ...(options.token ? { authorization: `Bearer ${options.token}` } : {})
    },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) })
  });
  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new ApiError("The server returned an invalid response.", response.status);
  }
  if (!response.ok) {
    const message = typeof data === "object" && data !== null && "error" in data && typeof data.error === "string"
      ? data.error
      : `Request failed (${response.status}).`;
    throw new ApiError(message, response.status);
  }
  return data as T;
}

export function getWebSocketUrl(matchId: string, since: number): string {
  const url = new URL("/ws", API_BASE || window.location.origin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.searchParams.set("matchId", matchId);
  url.searchParams.set("since", String(since));
  return url.toString();
}

export function readSession(): { token: string | null; user: Fan | null } {
  try {
    const token = localStorage.getItem("krikbuzz:token");
    const rawUser = localStorage.getItem("krikbuzz:user");
    return { token, user: rawUser ? JSON.parse(rawUser) as Fan : null };
  } catch (error) {
    console.error("Could not read the saved sign-in session:", error);
    return { token: null, user: null };
  }
}

export function saveSession(token: string, user: Fan | null): void {
  try {
    localStorage.setItem("krikbuzz:token", token);
    if (user) localStorage.setItem("krikbuzz:user", JSON.stringify(user));
  } catch (error) {
    console.error("Could not save your sign-in session:", error);
  }
}

export function clearSession(): void {
  localStorage.removeItem("krikbuzz:token");
  localStorage.removeItem("krikbuzz:user");
}
