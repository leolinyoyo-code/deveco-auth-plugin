// Shared constants: endpoints, the client shape, and the messages the
// plugin hands back when Huawei refuses something.

export const PROVIDER = "deveco"
export const NPM = "@ai-sdk/openai-compatible"

// The DevEco Code release these requests are shaped after.
export const CLIENT_VERSION = "0.3.1-stable"
export const APP_ID = "1008"

export const ACCESS_MS = 30 * 60 * 1000
export const REFRESH_LEAD_MS = 5 * 60 * 1000
export const MODELS_TTL_MS = 10 * 60 * 1000

export const ENDPOINTS = { studio: "https://cn.devecostudio.huawei.com" }
export const maasBase = () => `${ENDPOINTS.studio}/sse/codeGenie/maas/v2`

// The auth calls go out as DevEco Code's own auth client sends them.
export const AUTH_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "accept-language": "zh-CN",
}

export const MESSAGES = {
  MAINLAND_ONLY:
    "DevEco Code's models are only available in mainland China, and DevEco Code doesn't serve them from a European time zone.",
  CHINA_ACCOUNT_ONLY: "DevEco Code only serves mainland China HUAWEI IDs.",
  NO_KEY: "Paste a DevEco jwtToken in this provider's settings.",
  EXPIRED: "HUAWEI ID no longer accepts this sign-in; paste a new jwtToken.",
  REFUSED: (status) => `HUAWEI ID refused this sign-in (HTTP ${status}); paste a new jwtToken`,
}
