// The account's own model catalog, as DevEco Code maps it.

const MODALITIES = new Set(["text", "audio", "image", "video", "pdf"])

// reasoning_effort arrives as a JSON string: {levels: [...], default: "..."}.
// A plain comma list is accepted too, for older answers.
function efforts(raw) {
  if (typeof raw !== "string") return { levels: [] }
  try {
    const j = JSON.parse(raw)
    const levels = Array.isArray(j?.levels) ? j.levels.filter((l) => typeof l === "string") : []
    return { levels, default: typeof j?.default === "string" ? j.default : undefined }
  } catch {
    return { levels: raw.split(",").map((s) => s.trim()).filter(Boolean) }
  }
}

// modelsOf maps modelConfig's answer onto model rows: thinking_mode "on" is
// a reasoning model, tool_call_mode "tool_calls" calls tools, the
// reasoning_effort levels are its variants, and a model the answer's own
// exclusion list names is left out.
export function modelsOf(body) {
  if (body?.code !== 200 || !Array.isArray(body?.body?.inner_models)) {
    throw new Error("DevEco Code sent no model list")
  }

  const groups = body.body.inner_models
  const map = groups.findLast?.((g) => g?.task_default_model_map)?.task_default_model_map ?? {}
  const left = new Set(
    String(map.blacklist ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
  )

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
      const variants =
        reasoning && e.levels.length ? Object.fromEntries(e.levels.map((l) => [l, { reasoningEffort: l }])) : undefined

      rows[id] = {
        id,
        name: id,
        ...(group.group_name_cn || group.group_name ? { family: group.group_name_cn || group.group_name } : {}),
        limit: {
          context: Number(c.context_window) || 32768,
          output: Number.isFinite(output) && output > 0 ? output : 8192,
        },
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
