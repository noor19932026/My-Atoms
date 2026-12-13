// ─────────────────────────────────────────────────────────────
// 模型接入层：OpenAI 兼容协议，可换 qwen / gpt / deepseek
// 只做一件事：把「自然语言 + 当前 Spec」变成「新的 Spec」
// 不让模型写代码 —— 代码由确定性生成器产出，这是能编译通过的关键。
// ─────────────────────────────────────────────────────────────

// 端点、模型、密钥从同一配置选取，多个预设同时出现时禁止猜测。
const providers = [
  { key: process.env.DASHSCOPE_API_KEY, url: "https://dashscope.aliyuncs.com/compatible-mode/v1", model: "qwen-plus" },
  { key: process.env.OPENAI_API_KEY, url: "https://api.openai.com/v1", model: "gpt-4.1-mini" },
  { key: process.env.DEEPSEEK_API_KEY, url: "https://api.deepseek.com/v1", model: "deepseek-chat" },
].filter(p => p.key);
const preset = providers.length === 1 && !process.env.LLM_API_KEY ? providers[0] : undefined;
const BASE_URL = (process.env.LLM_BASE_URL || preset?.url || "").replace(/\/+$/, "");
const MODEL = process.env.LLM_MODEL || preset?.model || "";
const API_KEY = process.env.LLM_API_KEY || (preset?.url === BASE_URL ? preset.key : "") || "";

export const llmEnabled = () =>
  process.env.ATOMS_LLM_DISABLED !== "1" && Boolean(API_KEY && MODEL && BASE_URL);
export const llmModel = () => (llmEnabled() ? MODEL : "本地引擎");

function stripFences(text: string): string {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  return (fenced ? fenced[1] : text).trim();
}

export async function chatJson(args: {
  system: string;
  user: string;
  maxTokens?: number;
  timeoutMs?: number;
}): Promise<unknown> {
  if (!llmEnabled()) throw new Error("未配置模型 API Key");

  const res = await fetch(`${BASE_URL}/chat/completions`, {
    method: "POST",
    redirect: "error",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${API_KEY}`,
    },
    body: JSON.stringify({
      model: MODEL,
      messages: [
        { role: "system", content: args.system },
        { role: "user", content: args.user },
      ],
      temperature: 0.2,
      max_tokens: args.maxTokens ?? 1600,
      response_format: { type: "json_object" },
    }),
    signal: AbortSignal.timeout(args.timeoutMs ?? 30000),
  });

  if (!res.ok) {
    throw new Error(`模型调用失败 ${res.status}`);
  }

  const json = (await res.json()) as {
    choices?: { message?: { content?: string } }[];
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };

  const text = json.choices?.[0]?.message?.content;
  if (!text) throw new Error("模型返回为空");

  try {
    return JSON.parse(stripFences(text));
  } catch {
    throw new Error("模型返回的不是合法 JSON");
  }
}
