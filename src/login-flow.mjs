// The interactive sign-in: only usable when magpie runs on the same computer
// as the browser, because Huawei sends the browser back to
// http://127.0.0.1:<port>/callback and that loopback is the browser's own.
//
// On a server this path cannot work — the plugin also offers a "paste a
// jwtToken" method for that case.

import { createServer } from "node:http"
import { exec } from "node:child_process"
import { ENDPOINTS, APP_ID } from "./constants.mjs"
import { hex } from "./ids.mjs"
import { authGet } from "./auth.mjs"

// DevEco Code's own sign-in ports, in its order: the vendor's login page
// sends the browser back to one of these.
export const PORTS = [10101, 34567, 34568, 34569, 34570]
export const LOGIN_WAIT_MS = 10 * 60 * 1000

function listenOn(port) {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once("error", reject)
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject)
      resolve(server)
    })
  })
}

// listenLoopback takes the first of DevEco Code's ports that is free.
export async function listenLoopback(ports = PORTS) {
  let last
  for (const port of ports) {
    try {
      return await listenOn(port)
    } catch (e) {
      last = e
    }
  }
  throw new Error(
    `ports ${ports.join(", ")} are all in use (is DevEco Code signing in at the same time?): ${last?.message ?? last}`
  )
}

function readBody(req) {
  return new Promise((resolve) => {
    let body = ""
    req.on("data", (c) => (body += c))
    req.on("end", () => resolve(body))
    req.on("error", () => resolve(body))
  })
}

// waitForCallback resolves with the tempToken the login page sends back, by
// GET or a form POST to /callback: `code` must be this sign-in's state,
// `quit` is a cancel, and siteId 1 is the China site.
export function waitForCallback(server, { state, timeoutMs = LOGIN_WAIT_MS, signal } = {}) {
  const success = `${ENDPOINTS.studio}/console/DevEcoCode/loginSuccess`
  const failed = `${ENDPOINTS.studio}/console/DevEcoCode/loginFailed`
  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (fn, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener?.("abort", onAbort)
      fn(value)
    }
    const onAbort = () => finish(reject, new Error("sign-in cancelled"))
    if (signal?.aborted) return onAbort()
    signal?.addEventListener?.("abort", onAbort, { once: true })
    const timer = setTimeout(
      () => finish(reject, new Error(`no sign-in came back within ${Math.round(timeoutMs / 1000)} seconds`)),
      timeoutMs
    )
    server.on("request", async (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1")
      if (url.pathname !== "/callback") {
        res.writeHead(404)
        return res.end("Not Found")
      }
      const body = req.method === "POST" ? await readBody(req) : ""
      const params = body.trim() ? new URLSearchParams(body) : url.searchParams
      const go = (to) => {
        res.writeHead(302, { Location: to })
        res.end()
      }
      if (params.get("code") !== state) {
        res.writeHead(400)
        return res.end("Bad Request")
      }
      const quit = params.get("quit")
      if (quit === "true" || quit === "access_denied") {
        go(failed)
        return finish(reject, new Error("sign-in cancelled in the browser"))
      }
      const tempToken = params.get("tempToken")
      const siteId = params.get("siteId")
      if (!tempToken || !siteId) {
        go(failed)
        return finish(reject, new Error("the login page sent back no tempToken"))
      }
      if (siteId !== "1") {
        go(failed)
        return finish(reject, new Error("this is not a mainland China site account (siteId " + siteId + ")"))
      }
      go(success)
      finish(resolve, tempToken)
    })
  })
}

// jwtFor trades the callback's tempToken for the long-lived JWT (a bare text
// body). The tempToken is single-use.
export async function jwtFor(fetchImpl, tempToken) {
  const q = new URLSearchParams({
    tempToken: String(tempToken).split("&")[0],
    site: "CN",
    version: "1.0.0",
    appid: APP_ID,
  })
  const { status, text } = await authGet(fetchImpl, `${ENDPOINTS.studio}/authrouter/auth/api/temptoken/check?${q}`)
  if (status !== 200) throw new Error(`HUAWEI ID sign-in: the token exchange answered HTTP ${status}`)
  const jwt = text.trim()
  if (jwt.split(".").length !== 3) throw new Error("HUAWEI ID sign-in: the token exchange sent no JWT")
  return jwt
}

// openBrowser tries the platform's own opener. On a headless host this fails
// silently, which is why the caller also returns the URL.
export function openBrowser(url) {
  const cmd =
    process.platform === "win32"
      ? `start "" "${url}"`
      : process.platform === "darwin"
      ? `open "${url}"`
      : `xdg-open "${url}"`
  exec(cmd, () => {})
}
