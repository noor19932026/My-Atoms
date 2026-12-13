// Only the explicitly selected profile may supply credentials. Never search other providers for a missing value.
const stages = ["INTENT", "PLAN", "ITERATION", "WEB_GENERATE", "WEB_EDIT", "REPAIR", "DIAGNOSTICS"] as const;
type Stage = typeof stages[number];
type Env = Record<string, string | undefined>;
type ChatRequest = { system: string; user: string; stage?: Stage; signal?: AbortSignal };

function resolveConfig(env: Env) {
  const read = (name: string) => env[name]?.trim() ?? "";
  if (read("ATOMS_LLM_DISABLED") === "1") return { error: "ATOMS_LLM_DISABLED 已关闭模型" } as const;
  if (!["", "0"].includes(read("ATOMS_LLM_DISABLED"))) return { error: "ATOMS_LLM_DISABLED 只能为 0 或 1" } as const;

  // The original unprefixed custom settings remain usable without a provider selector.
  const provider = read("LLM_PROVIDER").toUpperCase() || "CUSTOM";
  if (!/^[A-Z][A-Z0-9_]{0,39}$/.test(provider) || provider === "LLM" || /^NEXT_PUBLIC(?:_|$)/.test(provider)) {
    return { error: "LLM_PROVIDER 无效，请指定服务端配置组" } as const;
  }
  const prefix = provider === "CUSTOM" ? "LLM" : provider;
  const key = read(prefix + "_API_KEY");
  const model = read(prefix + "_MODEL");
  const base = read(prefix + "_BASE_URL").replace(/\/+$/, "");
  const missing = ["MODEL", "BASE_URL", "API_KEY"].map(s => prefix + "_" + s).filter(name => !read(name));
  if (missing.length) return { error: "所选模型缺少 " + missing.join("、"), incomplete: true } as const;
  if (!/^[\x21-\x7e]+$/.test(key)) return { error: "模型密钥格式无效" } as const;
  if (/[\r\n]/.test(model) || model.length > 128 || model === key) return { error: "模型名称无效" } as const;

  let url: URL;
  try {
    url = new URL(base);
  } catch {
    return { error: "模型 BASE_URL 格式无效" } as const;
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if ((url.protocol !== "https:" && !(local && url.protocol === "http:")) ||
      url.username || url.password || url.search || url.hash || /[?#\\\s]/.test(base) ||
      url.pathname.toLowerCase().endsWith("/chat/completions")) {
    return { error: "模型 BASE_URL 需为 HTTPS 服务根地址或本机 HTTP 地址，请移除凭据、查询参数与 /chat/completions" } as const;
  }
  const temperature = read("LLM_TEMPERATURE") ? Number(read("LLM_TEMPERATURE")) : undefined;
  if (temperature !== undefined && (!Number.isFinite(temperature) || temperature < 0 || temperature > 2)) {
    return { error: "LLM_TEMPERATURE 需为 0 到 2 的数字" } as const;
  }
  for (const stage of ["", ...stages]) {
    for (const option of ["MAX_TOKENS", "TIMEOUT_MS"]) {
      const name = ["LLM", stage, option].filter(Boolean).join("_");
      const value = read(name);
      if (value && (!/^[1-9]\d*$/.test(value) || Number(value) > 2_147_483_647)) {
        return { error: name + " 需为有效正整数" } as const;
      }
    }
  }
  function limits(stage?: Stage) {
    const setting = (name: string) => (stage && read("LLM_" + stage + "_" + name)) || read("LLM_" + name);
    return {
      maxTokens: Number(setting("MAX_TOKENS")) || undefined,
      timeoutMs: Number(setting("TIMEOUT_MS")) || 30_000,
    };
  }
  return { provider, model, key, endpoint: base + "/chat/completions", temperature, limits } as const;
}

// Never return the key, endpoint or a raw provider response to a client or diagnostic script.
export function llmStatus() {
  const config = resolveConfig(process.env);
  if ("error" in config) return { enabled: false, reason: config.error, incomplete: "incomplete" in config } as const;
  return { enabled: true, provider: config.provider, model: config.model } as const;
}

export const llmEnabled = () => llmStatus().enabled;
export function llmModel() {
  const status = llmStatus();
  return status.enabled ? status.model : "模型未配置";
}

function stripFences(text: string): string {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  return (fenced ? fenced[1] : text).trim();
}

export async function chatText(args: ChatRequest, jsonMode = false): Promise<string> {
  const config = resolveConfig(process.env);
  if ("error" in config) throw new Error(config.error);
  const { maxTokens, timeoutMs } = config.limits(args.stage);
  const deadline = AbortSignal.timeout(timeoutMs);
  const res = await fetch(config.endpoint, {
    method: "POST",
    redirect: "error",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${config.key}`,
    },
    body: JSON.stringify({
      model: config.model,
      messages: [
        { role: "system", content: args.system },
        { role: "user", content: args.user },
      ],
      temperature: config.temperature,
      max_tokens: maxTokens,
      ...(jsonMode ? { response_format: { type: "json_object" } } : {}),
    }),
    signal: args.signal ? AbortSignal.any([args.signal, deadline]) : deadline,
  });

  if (!res.ok) {
    throw new Error(`模型调用失败 ${res.status}`);
  }

  const json = (await res.json()) as {
    choices?: { message?: { content?: string }; finish_reason?: string }[];
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };

  const text = json.choices?.[0]?.message?.content;
  if (!text || typeof text !== "string") throw new Error("模型返回为空");
  if (json.choices?.[0]?.finish_reason === "length") throw new Error("模型输出超长");
  return text;
}

export async function chatJson(args: ChatRequest): Promise<unknown> {
  const text = await chatText(args, true);
  try {
    return JSON.parse(stripFences(text));
  } catch {
    throw new Error("模型返回的不是合法 JSON");
  }
}
