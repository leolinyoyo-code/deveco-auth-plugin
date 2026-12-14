// The chat path: shape a caller's OpenAI request the way DevEco Code sends
// it, then hand the answer back as it came.

import { CLIENT_VERSION, ENDPOINTS, MESSAGES } from "./constants.mjs"
import { sessionOf, taskOf, freshId, hex } from "./ids.mjs"
import { europeanTimezone, localTimezone } from "./region.mjs"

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

// createChat holds the per-session Chat-Ids and the known model rows, and
// returns the fetch a caller's request goes through.
export function createChat({
  fetchImpl,
  accessOf,
  knownModels = () => ({}),  timezone = localTimezone,
  now = () => Date.now(),
}) {
  // One Chat-Id per session, as DevEco Code keeps one per session.
  const chatIds = new Map()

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

  return async function chat(getAuth, input, init) {
    if (europeanTimezone(timezone())) {
      return Response.json({ error: MESSAGES.MAINLAND_ONLY }, { status: 451, statusText: "Unavailable For Legal Reasons" })
    }

    const auth = await getAuth()
    const jwt = auth?.type === "api" ? String(auth.key ?? "").trim() : ""
    if (!jwt) return Response.json({ error: MESSAGES.NO_KEY }, { status: 401 })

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
        const row = knownModels(jwt)[model]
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
        } else {
          headers.set("accept", "text/event-stream")
        }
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
}
