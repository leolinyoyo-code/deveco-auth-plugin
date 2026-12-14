// The plugin itself: magpie / OpenCode hooks, the token cache and renewal.

import { ACCESS_MS, APP_ID, CLIENT_VERSION, ENDPOINTS, MESSAGES, MODELS_TTL_MS, NPM, PROVIDER, REFRESH_LEAD_MS, maasBase } from "./src/constants.mjs"
import { checkJwt } from "./src/auth.mjs"
import { modelsOf } from "./src/models.mjs"
import { usageOf } from "./src/usage.mjs"
import { createChat } from "./src/chat.mjs"
import { localTimezone } from "./src/region.mjs"
import { hex } from "./src/ids.mjs"
import { listenLoopback, waitForCallback, jwtFor, openBrowser, LOGIN_WAIT_MS } from "./src/login-flow.mjs"

export { ENDPOINTS } from "./src/constants.mjs"
export { checkJwt } from "./src/auth.mjs"
export { modelsOf } from "./src/models.mjs"
export { idFrom, freshId, sessionOf, taskOf } from "./src/ids.mjs"
export { europeanTimezone } from "./src/region.mjs"
export { listenLoopback, waitForCallback, jwtFor } from "./src/login-flow.mjs"

// jwtOf reads the long-lived JWT out of either kind of credential: the pasted
// one (type "api", key) or the one this plugin signed in for (type "oauth",
// refresh).
export function jwtOf(auth) {
  if (auth?.type === "api") return String(auth.key ?? "").trim()
  if (auth?.type === "oauth") return String(auth.refresh ?? "").trim()
  return ""
}


// A headless host can't drive a browser, and the callback would land on a
// loopback nobody is watching. Only offer the interactive sign-in when there
// is a desktop to open it on.
export function canOpenBrowser() {
  if (process.platform === "win32" || process.platform === "darwin") return true
  return Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY)
}

export function createPlugin({
  fetchImpl = globalThis.fetch,
  timezone = localTimezone,
  now = () => Date.now(),
  interactive = canOpenBrowser(),
} = {}) {
  // Everything below is keyed by the account's own jwtToken, so several
  // accounts of this provider never see each other's state.
  const tokens = new Map() // jwt -> { access, expires, userName, userId, realName }
  const catalogs = new Map() // jwt -> { rows, at }
  // Bounded: a long-lived process that sees many logins must not grow forever.
  const REMEMBER = 8
  const remember = (map, key, value) => {
    map.delete(key)
    map.set(key, value)
    while (map.size > REMEMBER) map.delete(map.keys().next().value)
  }

  // accessOf gives a live access token for the account.
  //
  // realName is not a gate: an account without real-name verification still
  // gets a working access token and still serves the models (measured).
  const accessOf = async (jwt, { force = false } = {}) => {
    const held = tokens.get(jwt)
    if (!force && held && held.expires - now() > 30_000) return held.access
    const info = await checkJwt(fetchImpl, jwt, true)
    remember(tokens, jwt, {
      access: info.access,
      expires: now() + ACCESS_MS,
      userName: info.userName,
      userId: info.userId,
      realName: info.realName,
    })
    return info.access
  }

  const chat = createChat({
    fetchImpl,
    accessOf,
    knownModels: (jwt) => catalogs.get(jwt)?.rows ?? {},
    timezone,
    now,
  })

  return {
    config: async (cfg) => {
      cfg.provider ??= {}
      // `??=` keeps a provider the user configured themselves.
      cfg.provider[PROVIDER] ??= { name: "DevEco Code", npm: NPM, api: maasBase(), models: {} }
    },

    provider: {
      id: PROVIDER,
      async models(provider, { auth } = {}) {
        const jwt = jwtOf(auth)
        if (!jwt) return provider?.models ?? {}
        const cached = catalogs.get(jwt)
        if (cached && now() - cached.at < MODELS_TTL_MS && Object.keys(cached.rows).length) return cached.rows

        let access
        try {
          access = await accessOf(jwt)
        } catch {
          return provider?.models ?? {}
        }

        let res
        try {
          res = await fetchImpl(
            `${ENDPOINTS.studio}/codeGenie/modelConfig?localVersion=0&pluginVersion=CLI.${CLIENT_VERSION}`,
            {
              headers: { Authorization: `Bearer ${access}`, "Content-Type": "application/json" },
              signal: AbortSignal.timeout(15_000),
            }
          )
        } catch {
          return provider?.models ?? {}
        }
        if (res.status === 401 || res.status === 403) {
          throw Object.assign(new Error(MESSAGES.REFUSED(res.status)), { signIn: "expired" })
        }
        if (!res.ok) throw new Error(`DevEco Code's model list answered HTTP ${res.status}`)

        let body
        try {
          body = await res.json()
        } catch {
          throw new Error("DevEco Code sent no model list")
        }
        const rows = modelsOf(body)
        remember(catalogs, jwt, { rows, at: now() })
        return rows
      },
    },

    auth: {
      provider: PROVIDER,
      refreshLead: REFRESH_LEAD_MS,
      // Two ways in, because the right one depends on where magpie runs:
      //
      //   oauth — magpie on your own computer. Huawei sends the browser back
      //           to 127.0.0.1, which is the same machine, so the sign-in
      //           finishes by itself. Nothing to paste.
      //   api   — magpie on a server. That loopback belongs to *your*
      //           computer, never the server, so run `npm run login` there
      //           and paste the jwtToken it prints.
      methods: [
        // Only offered where a browser can actually be opened: on a headless
        // server the callback would land on a loopback nobody watches.
        ...(interactive
          ? [
              {
                type: "oauth",
                label: "Sign in with HUAWEI ID (works when magpie runs on this computer)",
                async authorize(_inputs, { signal } = {}) {
                  const server = await listenLoopback()
                  const state = hex()
                  const port = server.address().port
                  const waiting = waitForCallback(server, { state, timeoutMs: LOGIN_WAIT_MS, signal })
                  // nobody may wait on it if the host gives up before the callback
                  waiting.catch(() => {})
                  const url = `${ENDPOINTS.studio}/console/DevEcoIDE/apply?port=${port}&appid=${APP_ID}&code=${state}`
                  openBrowser(url)
                  return {
                    url,
                    instructions:
                      "Sign in with your HUAWEI ID in the browser. This finishes by itself — keep the page open until it says so.",
                    method: "auto",
                    async callback() {
                      try {
                        const tempToken = await waiting
                        const jwt = await jwtFor(fetchImpl, tempToken)
                        // Read-only: rotating the session here would fight the
                        // copy magpie is about to store.
                        const info = await checkJwt(fetchImpl, jwt, false)
                        return {
                          type: "success",
                          access: info.access,
                          refresh: jwt,
                          expires: now() + ACCESS_MS,
                          ...(info.userId || info.userName ? { accountId: info.userId || info.userName } : {}),
                          ...(info.userName ? { username: info.userName } : {}),
                        }
                      } catch (e) {
                        return { type: "failed", error: e?.message ?? String(e) }
                      } finally {
                        try {
                          server.close()
                        } catch {}
                      }
                    },
                  }
                },
              },
            ]
          : []),
        {
          type: "api",
          label: "DevEco jwtToken (servers: run `npm run login` on your own computer, paste the long line it prints)",
        },
      ],

      // magpie renews an oauth sign-in's access token before it is due; the
      // JWT stays the same, so nothing is rotated.
      async refresh(stored) {
        const jwt = jwtOf(stored)
        if (stored?.type !== "oauth" || !jwt) return undefined
        try {
          const access = await accessOf(jwt, { force: true })
          return { access, refresh: jwt, expires: now() + ACCESS_MS }
        } catch {
          return undefined
        }
      },

      async loader(getAuth) {
        const auth = await getAuth()
        const jwt = jwtOf(auth)
        if (!jwt) return {}
        // Warm the access token so the first request doesn't pay for it.
        try {
          await accessOf(jwt)
        } catch {}
        return {
          baseURL: maasBase(),
          apiKey: "deveco-jwt",
          fetch: (input, init) => chat(getAuth, input, init),
        }
      },

      async usage(getAuth) {
        const auth = await getAuth()
        const jwt = jwtOf(auth)
        if (!jwt) return {}
        try {
          const value = await usageOf(fetchImpl, await accessOf(jwt))
          const held = tokens.get(jwt)
          const who = held?.userName || held?.userId
          return { ...value, ...(who ? { user: who } : {}) }
        } catch (e) {
          return {
            error: e?.message ?? String(e),
            windows: [],
            signIn: e?.signIn === "expired" ? "expired" : "kept",
          }
        }
      },
    },
  }
}

export const DevEcoCodePlugin = async () => createPlugin()
