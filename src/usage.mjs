// The account's credits, or its quota windows when credits aren't on.

import { ENDPOINTS, MESSAGES } from "./constants.mjs"
import { expired } from "./auth.mjs"
import { hex } from "./ids.mjs"

export async function usageOf(fetchImpl, access) {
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
    throw expired(MESSAGES.EXPIRED)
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
  for (const [key, name] of [
    ["userHourly", "Hourly"],
    ["userWeekly", "Weekly"],
    ["userMonthly", "Monthly"],
  ]) {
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
