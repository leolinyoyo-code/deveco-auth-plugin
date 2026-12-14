// DevEco Code's own ids: a prefix, "_", 12 hex digits and 14 base62
// characters, 30 characters in all. Huawei turns away a Session-Id or
// X-DevEco-Task over 32 characters.

import { createHash, randomBytes, randomUUID } from "node:crypto"

const B62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"
const base62 = (bytes) => Array.from(bytes, (b) => B62[b % 62]).join("")

export const ID_SHAPE = {
  ses: /^ses_[0-9a-f]{12}[0-9A-Za-z]{14}$/,
  msg: /^msg_[0-9a-f]{12}[0-9A-Za-z]{14}$/,
}

export const hex = () => randomUUID().replace(/-/g, "")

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
