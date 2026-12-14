// The plugin itself: magpie / OpenCode hooks, the token cache and renewal.

import { ACCESS_MS, CLIENT_VERSION, ENDPOINTS, MESSAGES, MODELS_TTL_MS, NPM, PROVIDER, REFRESH_LEAD_MS, maasBase } from "./src/constants.mjs"
import { checkJwt } from "./src/auth.mjs"
import { modelsOf } from "./src/models.mjs"
import { usageOf } from "./src/usage.mjs"
import { createChat } from "./src/chat.mjs"
import { localTimezone } from "./src/region.mjs"

export { ENDPOINTS } from "./src/constants.mjs"
export { checkJwt } from "./src/auth.mjs"
export { modelsOf } from "./src/models.mjs"
export { idFrom, freshId, sessionOf, taskOf } from "./src/ids.mjs"
export { europeanTimezone } from "./src/region.mjs"

export function createPlugin({ fetchImpl = globalThis.fetch, timezone = localTimezone, now = () => Date.now() } = {}) {
  // access token per jwtToken, renewed before it is due.
  const tokens = new Map()
  // the latest model list, for what a request adds to its body.
  let known = {}
  let knownAt = 0

  // accessOf gives a live access token for the account.
  //
  // realName is not a gate: an account without real-name verification still
  // gets a working access token and still serves the models (measured).
  const accessOf = async (jwt, { force = false } = {}) => {
    const held = tokens.get(jwt)
    if (!force && held && held.expires - now() > 30_000) return held.access
    const info = await checkJwt(fetchImpl, jwt, true)
    tokens.set(jwt, {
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
    knownModels: () => known,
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
        const jwt = auth?.type === "api" ? String(auth.key ?? "").trim() : ""
        if (!jwt) return provider?.models ?? {}
        if (knownAt && now() - knownAt < MODELS_TTL_MS && Object.keys(known).length) return known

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
        known = modelsOf(body)
        knownAt = now()
        return known
      },
    },

    auth: {
      provider: PROVIDER,
      refreshLead: REFRESH_LEAD_MS,
      // No OAuth: the callback has to land on the browser's own machine, so
      // you run `npm run login` there and paste the jwtToken it prints.
      methods: [
        {
          type: "api",
          label: "DevEco jwtToken (run `npm run login` on your own computer, paste the long line it prints)",
        },
      ],

      async loader(getAuth) {
        const auth = await getAuth()
        if (auth?.type !== "api" || !auth.key) return {}
        // Warm the access token so the first request doesn't pay for it.
        try {
          await accessOf(String(auth.key).trim())
        } catch {}
        return {
          baseURL: maasBase(),
          apiKey: "deveco-jwt",
          fetch: (input, init) => chat(getAuth, input, init),
        }
      },

      async usage(getAuth) {
        const auth = await getAuth()
        const jwt = auth?.type === "api" ? String(auth.key ?? "").trim() : ""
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
