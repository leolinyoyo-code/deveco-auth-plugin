// The auth side: the long-lived jwtToken becomes a 30-minute access token
// through Huawei's own token check.

import { AUTH_HEADERS, ENDPOINTS, MESSAGES } from "./constants.mjs"

export const expired = (message) => Object.assign(new Error(message), { signIn: "expired" })

// jwtOf reads the long-lived JWT out of either credential shape:
//
//   { type: "api",   key: "<jwt>" }      — pasted by the user (server)
//   { type: "oauth", refresh: "<jwt>" }  — this plugin's own sign-in (desktop)
//
// Every path that needs the token goes through this, so neither shape can be
// mistaken for "no token".
export function jwtOf(auth) {
  if (auth?.type === "api") return String(auth.key ?? "").trim()
  if (auth?.type === "oauth") return String(auth.refresh ?? "").trim()
  return ""
}

export async function authGet(fetchImpl, url, headers = {}) {
  const res = await fetchImpl(url, {
    headers: { ...AUTH_HEADERS, ...headers },
    redirect: "manual",
    signal: AbortSignal.timeout(30_000),
  })
  return { status: res.status, text: await res.text() }
}

// checkJwt turns the long-lived JWT into a 30-minute access token and the
// account's own status.
//
// realName is reported, not enforced: a HUAWEI ID without real-name
// verification still gets a working access token and still serves the
// models (measured against the live service). Only an absent accessToken
// or a non-CN account stops the sign-in.
export async function checkJwt(fetchImpl, jwt, refresh) {
  const { status, text } = await authGet(fetchImpl, `${ENDPOINTS.studio}/authrouter/auth/api/jwToken/check`, {
    refresh: refresh ? "true" : "false",
    jwtToken: jwt,
  })
  if (status === 401 || status === 403) throw expired(MESSAGES.REFUSED(status))
  if (status !== 200) throw new Error(`HUAWEI ID token check answered HTTP ${status}`)

  let body
  try {
    body = JSON.parse(text)
  } catch {
    throw new Error("HUAWEI ID token check sent no JSON")
  }

  const info = body?.userInfo
  if (!body?.status || !info?.accessToken) throw expired(MESSAGES.EXPIRED)

  const nationalCode = String(info.nationalCode ?? "").trim().toUpperCase()
  if (nationalCode !== "CN") throw expired(MESSAGES.CHINA_ACCOUNT_ONLY)

  return {
    access: info.accessToken,
    // Huawei answers the string "true", not a boolean.
    realName: String(info.realName) === "true",
    userName: typeof info.userName === "string" ? info.userName : "",
    userId: info.userId == null ? "" : String(info.userId),
    nationalCode,
  }
}
