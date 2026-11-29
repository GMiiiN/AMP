/** AMP member authentication uses the same API origin as consultations.
 * The token intentionally lives in memory only in this milestone.
 */
import type { Profile } from "../domain/model";

const baseUrl = (process.env.EXPO_PUBLIC_API_URL || "").replace(/\/$/, "");

export class AuthError extends Error {}

async function request<T>(path: string, method: string, body?: unknown, token?: string): Promise<T> {
  if (!/^https?:\/\//.test(baseUrl)) throw new AuthError("app/.env의 EXPO_PUBLIC_API_URL을 설정해 주세요.");
  let response: Response;
  try {
    response = await fetch(baseUrl + path, {
      method,
      headers: {
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  } catch {
    throw new AuthError("인증 서버에 연결하지 못했습니다. 서버 주소와 네트워크를 확인해 주세요.");
  }
  if (!response.ok) {
    const detail = await response.json().catch(() => null);
    throw new AuthError(typeof detail?.detail === "string" ? detail.detail : "인증 요청에 실패했습니다.");
  }
  return (response.status === 204 ? undefined : await response.json()) as T;
}

export async function registerMember(name: string, email: string, password: string) {
  return request<Profile>("/api/auth/register", "POST", { name, email, password });
}
export async function loginMember(email: string, password: string) {
  const result = await request<{ access_token: string }>("/api/auth/login", "POST", { email, password });
  const profile = await request<Profile>("/api/users/me", "GET", undefined, result.access_token);
  return { token: result.access_token, profile };
}
export async function logoutMember(token: string) {
  await request<void>("/api/auth/logout", "POST", undefined, token);
}
