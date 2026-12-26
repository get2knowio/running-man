export class ApiError extends Error {
  readonly status: number
  readonly code: string
  /** The whole error body: some refusals say what is needed (a confirmation, the current view). */
  readonly body: Record<string, unknown>

  constructor(status: number, code: string, message: string, body: Record<string, unknown> = {}) {
    super(message)
    this.status = status
    this.code = code
    this.body = body
  }
}

export async function apiFetch<T = unknown>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const res = await fetch(path, {
    ...options,
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...options.headers,
    },
  });

  if (res.status === 401) {
    window.location.href = "/login";
    throw new Error("Unauthorized");
  }

  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: res.statusText }));
    const code = body.error ?? `HTTP ${res.status}`;
    throw new ApiError(res.status, code, body.message ?? code, typeof body === "object" && body !== null ? body : {});
  }

  const text = res.status === 204 ? "" : await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

export const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))
