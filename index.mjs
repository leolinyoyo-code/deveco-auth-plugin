// DevEco Code (Huawei) provider for magpie / OpenCode.
//
// Unlike the community plugin, this one does NOT run an OAuth flow on the
// machine magpie lives on. Huawei's sign-in callback is bound to
// 127.0.0.1 of the browser's own computer, so a headless server can never
// complete it. Instead you run `login.mjs` on your own computer once, get
// a jwtToken, and paste it here as the account's key.
//
//   jwtToken (long-lived, days~weeks)
//        └─► GET /authrouter/auth/api/jwToken/check  → accessToken (30 min)
//                 └─► Authorization: Bearer <accessToken> on every call
//
// The access token is cached and renewed 5 minutes before it is due, so
// pasting the jwtToken once is normally enough for weeks.

import { createHash, randomBytes, randomUUID } from "node:crypto"

const PROVIDER = "deveco"
const NPM = "@ai-sdk/openai-compatible"
// The DevEco Code release these requests are shaped after.
const CLIENT_VERSION = "0.3.1-stable"
const APP_ID = "1008"
const ACCESS_MS = 30 * 60 * 1000
const REFRESH_LEAD_MS = 5 * 60 * 1000
const MODELS_TTL_MS = 10 * 60 * 1000

export const ENDPOINTS = { studio: "https://cn.devecostudio.huawei.com" }
const maasBase = () => `${ENDPOINTS.studio}/sse/codeGenie/maas/v2`

// The auth calls go out as DevEco Code's own auth client sends them.
const AUTH_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "accept-language": "zh-CN",
}

const MAINLAND_ONLY =
  "DevEco Code's models are only available in mainland China, and DevEco Code doesn't serve them from a European time zone."
const CHINA_ACCOUNT_ONLY = "DevEco Code only serves mainland China HUAWEI IDs."
// Huawei's userInfo.realName is reported, not enforced: an account without
// real-name verification still gets a working access token and still serves
// the models (measured). It is surfaced in `usage`, never used as a gate.

// region-policy.ts: DevEco Code refuses its models from these time zones.
const EUROPEAN_TIMEZONES = new Set([
  "Atlantic/Azores", "Atlantic/Canary", "Atlantic/Faroe", "Atlantic/Faeroe", "Atlantic/Madeira", "Atlantic/Reykjavik",
  "Arctic/Longyearbyen", "Atlantic/Jan_Mayen", "Africa/Ceuta", "Asia/Nicosia", "Asia/Famagusta", "America/Cayenne",
  "America/Guadeloupe", "America/Marigot", "America/Martinique", "America/Miquelon", "America/St_Barthelemy",
  "Indian/Kerguelen", "Indian/Mayotte", "Indian/Reunion", "Pacific/Gambier", "Pacific/Marquesas", "Pacific/Noumea",
  "Pacific/Tahiti", "Pacific/Wallis", "Antarctica/DumontDUrville", "America/Danmarkshavn", "America/Nuuk",
  "America/Godthab", "America/Scoresbysund", "America/Thule", "America/Aruba", "America/Curacao", "America/Kralendijk",
  "America/Lower_Princes", "America/Anguilla", "America/Cayman", "America/Grand_Turk", "America/Montserrat",
  "America/Tortola", "Atlantic/Bermuda", "Atlantic/South_Georgia", "Atlantic/Stanley", "Atlantic/St_Helena",
  "Indian/Chagos", "Pacific/Pitcairn", "Antarctica/Rothera", "Antarctica/Troll", "Asia/Yerevan", "Asia/Baku",
  "Asia/Tbilisi", "Asia/Almaty", "Asia/Aqtau", "Asia/Aqtobe", "Asia/Atyrau", "Asia/Oral", "Asia/Qostanay",
  "Asia/Qyzylorda", "Asia/Anadyr", "Asia/Barnaul", "Asia/Chita", "Asia/Irkutsk", "Asia/Kamchatka", "Asia/Khandyga",
  "Asia/Krasnoyarsk", "Asia/Magadan", "Asia/Novokuznetsk", "Asia/Novosibirsk", "Asia/Omsk", "Asia/Sakhalin",
  "Asia/Srednekolymsk", "Asia/Tomsk", "Asia/Ust-Nera", "Asia/Vladivostok", "Asia/Yakutsk", "Asia/Yekaterinburg",
  "CET", "EET", "WET", "MET", "GB", "GB-Eire", "Eire", "Iceland", "Poland", "Portugal", "Turkey", "Asia/Istanbul", "W-SU",
])

export function europeanTimezone(tz) {
  return typeof tz === "string" && (tz.startsWith("Europe/") || EUROPEAN_TIMEZONES.has(tz))
}

function localTimezone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone
  } catch {
    return undefined
  }
}

const hex = () => randomUUID().replace(/-/g, "")

// DevEco Code's own ids: a prefix, "_", 12 hex digits and 14 base62
// characters, 30 characters in all. Huawei turns away a Session-Id or
// X-DevEco-Task over 32 characters.
const B62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"
const ID_SHAPE = { ses: /^ses_[0-9a-f]{12}[0-9A-Za-z]{14}$/, msg: /^msg_[0-9a-f]{12}[0-9A-Za-z]{14}$/ }
const base62 = (bytes) => Array.from(bytes, (b) => B62[b % 62]).join("")

// idFrom gives the id of that shape a seed always maps to, so one caller's
// session or turn keeps one id, and two seeds don't share one.
export function idFrom(prefix, seed) {
  const d = createHash("sha256").update(String(seed)).digest()
  return `${prefix}_${d.subarray(0, 6).toString("hex")}${base62(d.subarray(6, 20))}`
}

// freshId is a new id, ascending as DevEco Code's are.
let lastMs = 0
let counter = 0
export function freshId(prefix, ms = Date.now()) {
  if (ms !== lastMs) {
    lastMs = ms
    counter = 0
  }
  counter++
  const n = (BigInt(ms) * 0x1000n + BigInt(counter)) & 0xffffffffffffn
  return `${prefix}_${n.toString(16).padStart(12, "0")}${base62(randomBytes(14))}`
}

// sessionOf is the ses_ id a caller's session goes to Huawei as.
export function sessionOf(caller) {
  const id = String(caller ?? "").trim()
  if (!id) return freshId("ses")
  return ID_SHAPE.ses.test(id) ? id : idFrom("ses", id)
}

// taskOf is X-DevEco-Task: the same for every step of one turn, new with
// the next user message.
export function taskOf(session, messages) {
  if (!Array.isArray(messages)) return freshId("msg")
  const users = messages.filter((m) => m?.role === "user")
  if (!users.length) return freshId("msg")
  return idFrom("msg", `${session}\n${users.length}\n${JSON.stringify(users.at(-1)?.content ?? "")}`)
}

const expired = (message) => Object.assign(new Error(message), { signIn: "expired" })

async function authGet(fetchImpl, url, headers = {}) {
  const res = await fetchImpl(url, {
    headers: { ...AUTH_HEADERS, ...headers },
    redirect: "manual",
    signal: AbortSignal.timeout(30_000),
  })
  return { status: res.status, text: await res.text() }
}

// checkJwt turns the long-lived JWT into a 30-minute access token and the
// account's own status.
export async function checkJwt(fetchImpl, jwt, refresh) {
  const { status, text } = await authGet(fetchImpl, `${ENDPOINTS.studio}/authrouter/auth/api/jwToken/check`, {
    refresh: refresh ? "true" : "false",
    jwtToken: jwt,
  })
  if (status === 401 || status === 403) throw expired(`HUAWEI ID refused this sign-in (HTTP ${status}); paste a new jwtToken`)
  if (status !== 200) throw new Error(`HUAWEI ID token check answered HTTP ${status}`)
  let body
  try {
    body = JSON.parse(text)
  } catch {
    throw new Error("HUAWEI ID token check sent no JSON")
  }
  const info = body?.userInfo
  if (!body?.status || !info?.accessToken) throw expired("HUAWEI ID no longer accepts this sign-in; paste a new jwtToken")
  if (String(info.nationalCode ?? "").trim().toUpperCase() !== "CN") throw expired(CHINA_ACCOUNT_ONLY)
  return {
    access: info.accessToken,
    // Huawei answers the string "true", not a boolean.
    realName: String(info.realName) === "true",
    userName: typeof info.userName === "string" ? info.userName : "",
    userId: info.userId == null ? "" : String(info.userId),
    nationalCode: String(info.nationalCode ?? "").trim().toUpperCase(),
  }
}

// modelsOf maps modelConfig's answer onto model rows: thinking_mode "on" is
// a reasoning model, tool_call_mode "tool_calls" calls tools, the
// reasoning_effort levels are its variants, and a model the answer's own
// exclusion list names is left out.
const MODALITIES = new Set(["text", "audio", "image", "video", "pdf"])

function efforts(raw) {
  if (typeof raw !== "string") return { levels: [] }
  try {
    const j = JSON.parse(raw)
    const levels = Array.isArray(j?.levels) ? j.levels.filter((l) => typeof l === "string") : []
    return { levels, default: typeof j?.default === "string" ? j.default : undefined }
  } catch {
    const levels = raw.split(",").map((s) => s.trim()).filter(Boolean)
    return { levels }
  }
}

export function modelsOf(body) {
  if (body?.code !== 200 || !Array.isArray(body?.body?.inner_models)) throw new Error("DevEco Code sent no model list")
  const groups = body.body.inner_models
  const map = groups.findLast?.((g) => g?.task_default_model_map)?.task_default_model_map ?? {}
  const left = new Set(String(map.blacklist ?? "").split(",").map((s) => s.trim()).filter(Boolean))
  const rows = {}
  for (const group of groups) {
    for (const c of Array.isArray(group?.model_configs) ? group.model_configs : []) {
      const id = typeof c?.model_id === "string" ? c.model_id : ""
      if (!id || left.has(id) || rows[id]) continue
      const reasoning = c.thinking_mode === "on"
      const tools = c.tool_call_mode === "tool_calls"
      const input = (Array.isArray(c.input_modalities) ? c.input_modalities : []).filter((m) => MODALITIES.has(m))
      const inputs = input.length ? input : ["text"]
      const output = typeof c.output === "number" ? c.output : parseInt(c.output, 10)
      const e = efforts(c.reasoning_effort)
      const variants = reasoning && e.levels.length
        ? Object.fromEntries(e.levels.map((l) => [l, { reasoningEffort: l }]))
        : undefined
      rows[id] = {
        id,
        name: id,
        ...(group.group_name_cn || group.group_name ? { family: group.group_name_cn || group.group_name } : {}),
        limit: { context: Number(c.context_window) || 32768, output: Number.isFinite(output) && output > 0 ? output : 8192 },
        reasoning,
        tool_call: tools,
        attachment: inputs.includes("image"),
        modalities: { input: inputs, output: ["text"] },
        capabilities: {
          reasoning,
          toolcall: tools,
          attachment: inputs.includes("image"),
          input: Object.fromEntries(inputs.map((m) => [m, true])),
          output: { text: true },
        },
        cost: { input: 0, output: 0 },
        ...(variants ? { variants } : {}),
        ...(reasoning && e.default ? { options: { reasoningEffort: e.default } } : {}),
      }
    }
  }
  return rows
}

function headersOf(init) {
  const h = new Headers(init?.headers ?? {})
  h.delete("authorization")
  return h
}

// endsThen hands back the response with `done` called once its body has been
// read to the end, failed or been cancelled: the turn is over then, as
// DevEco Code leaves the queue when its stream ends or is interrupted.
function endsThen(res, done) {
  let fired = false
  const fire = () => {
    if (fired) return
    fired = true
    try {
      done()
    } catch {}
  }
  if (!res.body) {
    fire()
    return res
  }
  const reader = res.body.getReader()
  const body = new ReadableStream({
    async pull(controller) {
      try {
        const { done: d, value } = await reader.read()
        if (d) {
          fire()
          controller.close()
          return
        }
        controller.enqueue(value)
      } catch (e) {
        fire()
        controller.error(e)
      }
    },
    cancel(reason) {
      fire()
      return reader.cancel(reason)
    },
  })
  return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers })
}

export function createPlugin({
  fetchImpl = globalThis.fetch,
  timezone = localTimezone,
  now = () => Date.now(),
} = {}) {
  // One Chat-Id per session, as DevEco Code keeps one per session.
  const chatIds = new Map()
  // access token per jwtToken, renewed before it is due.
  const tokens = new Map()
  // the latest model list, for what a request adds to its body.
  let known = {}
  let knownAt = 0

  // accessOf gives a live access token for the account.
  //
  // Note: Huawei's userInfo.realName is NOT a gate. The official client
  // checks it, but a HUAWEI ID without real-name verification still gets a
  // working access token and still serves the models — measured, not assumed.
  // So the token is cached whatever realName says, and only an absent
  // accessToken or a non-CN account stops us.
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

  const exitQueue = (access, model, session, chatId, task) =>
    fetchImpl(`${ENDPOINTS.studio}/sse/codeGenie/exitSessionQueue?modelId=${encodeURIComponent(model)}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Session-Id": session,
        "x-deveco-session": session,
        "x-deveco-task": task,
        "Chat-Id": chatId,
        authorization: `Bearer ${access}`,
      },
      signal: AbortSignal.timeout(5000),
    }).catch(() => {})

  const chat = async (getAuth, input, init) => {
    if (europeanTimezone(timezone())) {
      return Response.json({ error: MAINLAND_ONLY }, { status: 451, statusText: "Unavailable For Legal Reasons" })
    }
    const auth = await getAuth()
    const jwt = auth?.type === "api" ? String(auth.key ?? "").trim() : ""
    if (!jwt) return Response.json({ error: "Paste a DevEco jwtToken in this provider's settings." }, { status: 401 })

    let access
    try {
      access = await accessOf(jwt)
    } catch (e) {
      return Response.json({ error: e?.message ?? String(e) }, { status: e?.signIn === "expired" ? 401 : 502 })
    }

    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url)
    const headers = headersOf(init)
    const session = sessionOf(
      headers.get("x-deveco-session") || headers.get("x-magpie-session") || headers.get("x-session-affinity")
    )
    // DevEco Code sends its session as x-deveco-session and Session-Id only.
    for (const k of ["x-session-affinity", "x-session-id", "x-parent-session-id"]) headers.delete(k)

    let chatId = chatIds.get(session)
    if (!chatId) {
      chatId = hex()
      if (chatIds.size > 500) chatIds.delete(chatIds.keys().next().value)
      chatIds.set(session, chatId)
    }

    headers.set("authorization", `Bearer ${access}`)
    headers.set("lang", "en")
    headers.set("Chat-Id", chatId)
    headers.set("Session-Id", session)
    headers.set("x-deveco-session", session)
    headers.set("x-deveco-client", `deveco-code@${CLIENT_VERSION}`)
    headers.set("User-Agent", `deveco/${CLIENT_VERSION}`)
    // DevEco Code's "help improve" switch, off unless the user turns it on there.
    headers.set("X-DevEco-Improvement-Enabled", "false")

    let body = init?.body
    let model = ""
    let task = ""
    if (typeof body === "string" && /\/chat\/completions\/?$/.test(url.pathname)) {
      try {
        const json = JSON.parse(body)
        model = typeof json.model === "string" ? json.model : ""
        const row = known[model]
        if (row?.reasoning) {
          json.thinking ??= { type: "enabled" }
          if (json.reasoning_effort === undefined && row.options?.reasoningEffort) {
            json.reasoning_effort = row.options.reasoningEffort
          }
        }
        task = taskOf(session, json.messages)
        // no-stream answers JSON only (406 to text/event-stream), the stream
        // only text/event-stream (406 to a caller's application/json).
        if (json.stream !== true) {
          url.pathname = url.pathname.replace(/\/$/, "").replace(/\/chat\/completions$/, "/no-stream/chat/completions")
          headers.set("accept", "application/json")
        } else headers.set("accept", "text/event-stream")
        body = JSON.stringify(json)
        headers.delete("content-length")
      } catch {}
    }
    headers.set("x-deveco-task", task || freshId("msg"))

    let res = await fetchImpl(url, { ...init, headers, body })
    // A 401 mid-session usually means the access token expired early: renew
    // once and retry, as DevEco Code does.
    if (res.status === 401) {
      try {
        const fresh = await accessOf(jwt, { force: true })
        headers.set("authorization", `Bearer ${fresh}`)
        res = await fetchImpl(url, { ...init, headers, body })
        access = fresh
      } catch {}
    }
    if (!model) return res
    return endsThen(res, () => exitQueue(access, model, session, chatId, task))
  }

  const usageOf = async (access) => {
    const post = (path, extra = {}) =>
      fetchImpl(`${ENDPOINTS.studio}${path}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${access}`, lang: "cn", ...extra },
        signal: AbortSignal.timeout(15_000),
      })
    const res = await post("/codeGenie/credit/query", { "Content-Type": "application/json;charset=UTF-8" })
    let body
    try {
      body = await res.json()
    } catch {}
    if (body?.code === 401 || body?.errorCode === 4016 || body?.errorCode === 5002) {
      throw expired("DevEco Code refused this sign-in; paste a new jwtToken")
    }
    const notBuilt = res.status === 404 || res.status === 501 || (res.status === 401 && body?.code === 124002)
    const disabled = res.status === 200 && body?.code === 409
    if (!notBuilt && !disabled) {
      if (res.status !== 200 || body?.code !== 200) {
        throw new Error(body?.message || `DevEco Code credits answered HTTP ${res.status}`)
      }
      const num = (v) => (v === "" || v == null ? NaN : Number(v))
      const balance = num(body.data?.availableCredit)
      if (!Number.isFinite(balance)) throw new Error("DevEco Code sent no credit balance")
      const used = num(body.data?.totalUsedCredit)
      const total = num(body.data?.totalGrantedCredit)
      return {
        windows: [
          {
            name: "Credits",
            balance: Math.max(0, balance),
            unit: "credits",
            ...(Number.isFinite(used) && Number.isFinite(total) && total > 0
              ? { display: `${used} / ${total} used · ${balance} left` }
              : {}),
          },
        ],
      }
    }
    // Credits not on for the account: the token windows DevEco Code shows then.
    const q = await post("/sse/codeGenie/queryUsageQuota", { "Content-Type": "application/json", "Chat-Id": hex() })
    let quota
    try {
      quota = await q.json()
    } catch {}
    if (!q.ok) throw new Error(`DevEco Code quota answered HTTP ${q.status}`)
    const windows = []
    for (const [key, name] of [["userHourly", "Hourly"], ["userWeekly", "Weekly"], ["userMonthly", "Monthly"]]) {
      const w = quota?.data?.[key]
      if (!w?.enabled) continue
      const u = Object.values(w.usage ?? {})[0]
      if (!u || !(Number(u.total) > 0)) continue
      const at = Date.parse(w.nextResetTime ?? "")
      windows.push({
        name,
        used: Math.min(100, (Number(u.used) / Number(u.total)) * 100),
        amount: Number(u.used),
        limit: Number(u.total),
        ...(Number.isFinite(at) ? { resetsAt: new Date(at).toISOString() } : {}),
      })
    }
    if (!windows.length) throw new Error("DevEco Code sent no usage windows")
    return { windows }
  }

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
          throw expired(`DevEco Code refused this sign-in (HTTP ${res.status}); paste a new jwtToken`)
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
      // you run login.mjs there and paste the jwtToken it prints.
      methods: [
        {
          type: "api",
          label: "DevEco jwtToken (run login.mjs on your own computer, paste the long line it prints)",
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
          const value = await usageOf(await accessOf(jwt))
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

export const _internal = {
  createPlugin,
  idFrom,
  freshId,
  sessionOf,
  taskOf,
  modelsOf,
  checkJwt,
  europeanTimezone,
  ENDPOINTS,
  CLIENT_VERSION,
}
