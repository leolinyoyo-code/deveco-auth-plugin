// Offline tests: a fake Huawei, no network, no real account.
//   node test.mjs
import assert from "node:assert/strict"
import { createPlugin, checkJwt, modelsOf, idFrom, freshId, sessionOf, taskOf, jwtOf } from "../index.mjs"

const JWT = "aaa.bbb.ccc"
const ACCESS = "ACCESS-TOKEN-1"

const modelConfig = {
  code: 200,
  body: {
    inner_models: [
      {
        group_name: "GLM",
        model_configs: [
          {
            model_id: "GLM-5.3-DevEco",
            thinking_mode: "on",
            tool_call_mode: "tool_calls",
            input_modalities: ["text"],
            context_window: "170000",
            output: "32000",
            reasoning_effort: JSON.stringify({ levels: ["low", "high", "max"], default: "high" }),
          },
        ],
      },
      {
        group_name: "DeepSeek",
        model_configs: [
          {
            model_id: "DeepSeek-V4.1-Flash-1017",
            thinking_mode: "on",
            tool_call_mode: "tool_calls",
            input_modalities: ["text", "image", "video"],
            context_window: "1048576",
            output: "131072",
            reasoning_effort: JSON.stringify({ levels: ["low", "high", "max"], default: "high" }),
          },
        ],
      },
      { task_default_model_map: { blacklist: "retired-model" } },
      { group_name: "Old", model_configs: [{ model_id: "retired-model" }] },
    ],
  },
}

let seen = []
const fake = async (input, init = {}) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
  seen.push({ url, headers: new Headers(init.headers ?? {}), body: init.body })
  if (url.includes("/authrouter/auth/api/jwToken/check")) {
    return new Response(
      JSON.stringify({
        status: true,
        userInfo: {
          accessToken: ACCESS,
          realName: "true",
          nationalCode: "CN",
          userName: "tester",
          userId: 12345,
        },
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    )
  }
  if (url.includes("/codeGenie/modelConfig")) {
    return new Response(JSON.stringify(modelConfig), { status: 200 })
  }
  if (url.includes("/codeGenie/exitSessionQueue")) {
    return new Response("{}", { status: 200 })
  }
  return new Response('{"ok":true}', { status: 200, headers: { "content-type": "application/json" } })
}

// ---- id helpers ---------------------------------------------------------
const a = idFrom("ses", "same")
assert.equal(a, idFrom("ses", "same"), "idFrom is stable for one seed")
assert.notEqual(a, idFrom("ses", "other"), "different seeds differ")
assert.match(a, /^ses_[0-9a-f]{12}[0-9A-Za-z]{14}$/)
assert.equal(a.length, 30)
assert.match(freshId("msg"), /^msg_[0-9a-f]{12}[0-9A-Za-z]{14}$/)
assert.equal(sessionOf("ses_0123456789ab0123456789abcd").length, 30)
assert.equal(sessionOf("uuid-of-something").length, 30)
assert.match(taskOf("ses_x", [{ role: "user", content: "hi" }]), /^msg_/)
console.log("✓ id helpers")

// ---- checkJwt -----------------------------------------------------------
const info = await checkJwt(fake, JWT, false)
assert.equal(info.access, ACCESS)
assert.equal(info.realName, true)
assert.equal(info.nationalCode, "CN")
assert.equal(info.userName, "tester")
console.log("✓ checkJwt parses userInfo")

// realName must be the string "true", not 1/true-ish
const fakeNoRealName = async () =>
  new Response(JSON.stringify({ status: true, userInfo: { accessToken: "X", realName: "1", nationalCode: "CN" } }))
assert.equal((await checkJwt(fakeNoRealName, JWT, false)).realName, false)
console.log("✓ realName is a strict string comparison")

// non-CN is refused
const fakeNonCN = async () =>
  new Response(JSON.stringify({ status: true, userInfo: { accessToken: "X", realName: "true", nationalCode: "SG" } }))
await assert.rejects(() => checkJwt(fakeNonCN, JWT, false), /mainland China/)
console.log("✓ non-CN account refused")

// ---- modelsOf -----------------------------------------------------------
const rows = modelsOf(modelConfig)
assert.deepEqual(Object.keys(rows).sort(), ["DeepSeek-V4.1-Flash-1017", "GLM-5.3-DevEco"])
assert.equal(rows["GLM-5.3-DevEco"].limit.context, 170000)
assert.equal(rows["GLM-5.3-DevEco"].limit.output, 32000)
assert.equal(rows["GLM-5.3-DevEco"].reasoning, true)
assert.equal(rows["DeepSeek-V4.1-Flash-1017"].limit.context, 1048576)
assert.equal(rows["DeepSeek-V4.1-Flash-1017"].attachment, true)
assert.deepEqual(Object.keys(rows["GLM-5.3-DevEco"].variants).sort(), ["high", "low", "max"])
assert.equal(rows["GLM-5.3-DevEco"].options.reasoningEffort, "high")
console.log("✓ modelsOf maps the catalog, drops the blacklist")

// ---- plugin: loader + chat ---------------------------------------------
const plugin = createPlugin({ fetchImpl: fake, timezone: () => "Asia/Shanghai" })
const auth = { type: "api", key: JWT }
const getAuth = async () => auth

const opts = await plugin.auth.loader(getAuth)
assert.equal(opts.baseURL, "https://cn.devecostudio.huawei.com/sse/codeGenie/maas/v2")
assert.equal(typeof opts.fetch, "function")
console.log("✓ loader returns baseURL + fetch")

// first the model list, so reasoning gets enabled
const models = await plugin.provider.models({ models: {} }, { auth })
assert.ok(models["GLM-5.3-DevEco"])

seen = []
const body = JSON.stringify({ model: "GLM-5.3-DevEco", stream: false, messages: [{ role: "user", content: "hi" }] })
const res = await opts.fetch(opts.baseURL + "/chat/completions", {
  method: "POST",
  headers: { "content-type": "application/json", "x-magpie-session": "sess-abc" },
  body,
})
assert.equal(res.status, 200)

const call = seen.find((s) => s.url.includes("chat/completions"))
assert.ok(call.url.includes("/no-stream/chat/completions"), "non-stream goes to /no-stream: " + call.url)
assert.equal(call.headers.get("authorization"), `Bearer ${ACCESS}`)
assert.equal(call.headers.get("x-deveco-client"), "deveco-code@0.3.1-stable")
assert.equal(call.headers.get("user-agent"), "deveco/0.3.1-stable")
assert.equal(call.headers.get("accept"), "application/json")
assert.equal(call.headers.get("x-deveco-improvement-enabled"), "false")
const sid = call.headers.get("x-deveco-session")
const tid = call.headers.get("x-deveco-task")
assert.match(sid, /^ses_[0-9a-f]{12}[0-9A-Za-z]{14}$/)
assert.match(tid, /^msg_[0-9a-f]{12}[0-9A-Za-z]{14}$/)
assert.ok(sid.length <= 32 && tid.length <= 32, "ids must fit in 32 chars")
assert.equal(call.headers.get("session-id"), sid)
assert.ok(call.headers.get("chat-id"))
const sent = JSON.parse(call.body)
assert.deepEqual(sent.thinking, { type: "enabled" })
assert.equal(sent.reasoning_effort, "high")
console.log("✓ chat: URL routing, headers, ids, reasoning")

// streaming keeps the SSE path and asks for text/event-stream
seen = []
await opts.fetch(opts.baseURL + "/chat/completions", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ model: "GLM-5.3-DevEco", stream: true, messages: [{ role: "user", content: "hi" }] }),
})
const s = seen.find((x) => x.url.includes("chat/completions"))
assert.ok(s.url.endsWith("/maas/v2/chat/completions"), "stream keeps the SSE path: " + s.url)
assert.equal(s.headers.get("accept"), "text/event-stream")
console.log("✓ chat: streaming keeps the SSE path")

// a long caller session id is compacted, not forwarded raw
seen = []
await opts.fetch(opts.baseURL + "/chat/completions", {
  method: "POST",
  headers: { "content-type": "application/json", "x-magpie-session": "a".repeat(80) },
  body: JSON.stringify({ model: "GLM-5.3-DevEco", stream: true, messages: [{ role: "user", content: "hi" }] }),
})
const long = seen.find((x) => x.url.includes("chat/completions"))
assert.ok(long.headers.get("x-deveco-session").length <= 32)
console.log("✓ chat: long session ids are compacted")

// ---- realName is NOT a gate (measured against the real service) ---------
const fakeUnverified = async (input, init = {}) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
  if (url.includes("/authrouter/auth/api/jwToken/check")) {
    return new Response(
      JSON.stringify({
        status: true,
        userInfo: { accessToken: "ACCESS-UNVERIFIED", realName: "false", nationalCode: "CN", userName: "no-realname" },
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    )
  }
  if (url.includes("/codeGenie/modelConfig")) return new Response(JSON.stringify(modelConfig), { status: 200 })
  return new Response('{"ok":true}', { status: 200 })
}
const uv = createPlugin({ fetchImpl: fakeUnverified, timezone: () => "Asia/Shanghai" })
const uvAuth = { type: "api", key: JWT }
const uvOpts = await uv.auth.loader(async () => uvAuth)
assert.equal(uvOpts.baseURL, "https://cn.devecostudio.huawei.com/sse/codeGenie/maas/v2", "unverified account still loads")
const uvModels = await uv.provider.models({ models: {} }, { auth: uvAuth })
assert.ok(uvModels["GLM-5.3-DevEco"], "unverified account still gets the model list")
console.log("✓ realName=false does not block anything")

// ---- european timezone -> 451 ------------------------------------------
const eu = createPlugin({ fetchImpl: fake, timezone: () => "Europe/Berlin" })
const euOpts = await eu.auth.loader(getAuth)
const euRes = await euOpts.fetch("https://x/chat/completions", { method: "POST", body: "{}" })
assert.equal(euRes.status, 451)
console.log("✓ European timezone refused with 451")

// ---- missing key -------------------------------------------------------
const none = createPlugin({ fetchImpl: fake })
const noneOpts = await none.auth.loader(async () => ({ type: "api", key: "" }))
assert.deepEqual(noneOpts, {})
console.log("✓ no jwtToken -> loader returns nothing")

// ---- several accounts stay apart ---------------------------------------
const tagOf = (h) => {
  const s = String(h ?? "")
  return s.includes("BBB") || s.endsWith("-B") ? "B" : "A"
}
const twoAccounts = async (input, init = {}) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
  const headers = new Headers(init.headers ?? {})
  if (url.includes("/authrouter/auth/api/jwToken/check")) {
    const t = tagOf(headers.get("jwtToken"))
    return new Response(
      JSON.stringify({
        status: true,
        userInfo: { accessToken: "ACCESS-" + t, realName: "false", nationalCode: "CN", userName: "user" + t },
      }),
      { status: 200 }
    )
  }
  if (url.includes("/codeGenie/modelConfig")) {
    const t = tagOf(headers.get("authorization"))
    return new Response(
      JSON.stringify({
        code: 200,
        body: {
          inner_models: [
            {
              model_configs: [
                { model_id: "MODEL-" + t, thinking_mode: "off", tool_call_mode: "tool_calls", context_window: "1000", output: "100" },
              ],
            },
          ],
        },
      }),
      { status: 200 }
    )
  }
  return new Response('{"ok":true}', { status: 200 })
}

const multi = createPlugin({ fetchImpl: twoAccounts, timezone: () => "Asia/Shanghai" })
const accA = { type: "api", key: "aaa.AAA.ccc" }
const accB = { type: "api", key: "aaa.BBB.ccc" }

const listA = await multi.provider.models({ models: {} }, { auth: accA })
const listB = await multi.provider.models({ models: {} }, { auth: accB })
assert.deepEqual(Object.keys(listA), ["MODEL-A"], "account A keeps its own catalog")
assert.deepEqual(Object.keys(listB), ["MODEL-B"], "account B keeps its own catalog")

// each account's requests carry its own access token
const chatReqs = []
const multi2 = createPlugin({
  fetchImpl: async (input, init = {}) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
    const headers = new Headers(init.headers ?? {})
    if (url.includes("/authrouter/auth/api/jwToken/check")) {
      const t = tagOf(headers.get("jwtToken"))
      return new Response(
        JSON.stringify({
          status: true,
          userInfo: { accessToken: "ACCESS-" + t, realName: "false", nationalCode: "CN", userName: "user" + t },
        }),
        { status: 200 }
      )
    }
    if (url.includes("/chat/completions")) {
      chatReqs.push(headers.get("authorization"))
      return new Response('{"ok":true}', { status: 200 })
    }
    return new Response('{"ok":true}', { status: 200 })
  },
  timezone: () => "Asia/Shanghai",
})
const oA = await multi2.auth.loader(async () => accA)
const oB = await multi2.auth.loader(async () => accB)
await oA.fetch("https://x/chat/completions", {
  method: "POST",
  body: JSON.stringify({ model: "MODEL-A", stream: true, messages: [{ role: "user", content: "hi" }] }),
})
await oB.fetch("https://x/chat/completions", {
  method: "POST",
  body: JSON.stringify({ model: "MODEL-B", stream: true, messages: [{ role: "user", content: "hi" }] }),
})
assert.deepEqual(chatReqs, ["Bearer ACCESS-A", "Bearer ACCESS-B"], "each account uses its own access token")
console.log("✓ two accounts: separate catalogs, separate access tokens")

// ---- oauth sign-in when magpie runs on the same machine ----------------
const oauthFake = async (input) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
  if (url.includes("/temptoken/check")) return new Response("header.payload.signature", { status: 200 })
  if (url.includes("/jwToken/check")) {
    return new Response(
      JSON.stringify({
        status: true,
        userInfo: { accessToken: "ACC-OAUTH", realName: "false", nationalCode: "CN", userName: "oauthuser", userId: "777" },
      }),
      { status: 200 }
    )
  }
  return new Response("{}", { status: 200 })
}

const oauthPlugin = createPlugin({ fetchImpl: oauthFake, timezone: () => "Asia/Shanghai", interactive: true })
const oauthMethod = oauthPlugin.auth.methods.find((m) => m.type === "oauth")
assert.ok(oauthMethod, "an oauth method is offered")

const flow = await oauthMethod.authorize({}, {})
const flowURL = new URL(flow.url)
const cbPort = flowURL.searchParams.get("port")
const cbState = flowURL.searchParams.get("code")
assert.match(flowURL.pathname, /DevEcoIDE\/apply$/)
assert.equal(flowURL.searchParams.get("appid"), "1008")
assert.ok(cbPort && cbState, "the login URL carries port and code")

// the browser comes back to 127.0.0.1 — same machine, so it really arrives
const cb = await fetch(`http://127.0.0.1:${cbPort}/callback?code=${cbState}&tempToken=TT&siteId=1`, {
  redirect: "manual",
})
assert.equal(cb.status, 302)
const cred = await flow.callback()
assert.equal(cred.type, "success")
assert.equal(cred.access, "ACC-OAUTH")
assert.equal(cred.refresh, "header.payload.signature", "the JWT is kept as the refresh credential")
assert.equal(cred.accountId, "777")
console.log("✓ oauth sign-in: local callback completes by itself")

// Regression: an oauth credential must also work on the chat path. 0.2.3
// only taught models/loader/usage about oauth, so chat saw a credential with
// no `key` and answered "paste a jwtToken" (401).
const oauthCred = { type: "oauth", refresh: cred.refresh }
const chatOpts = await oauthPlugin.auth.loader(async () => oauthCred)
assert.equal(typeof chatOpts.fetch, "function", "oauth credential loads a chat fetch")
const chatRes = await chatOpts.fetch("https://x/chat/completions", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ model: "GLM-5.3-DevEco", stream: true, messages: [{ role: "user", content: "hi" }] }),
})
assert.notEqual(chatRes.status, 401, "oauth credential must not be judged 'no token' on chat")
console.log("✓ oauth credential reaches the chat path (401 regression covered)")

// jwtOf reads either credential shape
assert.equal(jwtOf({ type: "api", key: "K" }), "K")
assert.equal(jwtOf({ type: "oauth", refresh: "R" }), "R")
assert.equal(jwtOf({}), "")
console.log("✓ jwtOf reads both credential shapes")

// a headless host offers only the paste-a-token path
const headless = createPlugin({ fetchImpl: oauthFake, interactive: false })
assert.equal(headless.auth.methods.filter((m) => m.type === "oauth").length, 0, "no browser, no oauth")
assert.equal(headless.auth.methods.filter((m) => m.type === "api").length, 1, "the paste path stays")
console.log("✓ headless host: oauth hidden, paste-a-token kept")

console.log("\nall tests passed")
