// ─────────────────────────────────────────────────────────────
// 模型接入层：OpenAI 兼容协议，可换 qwen / gpt / deepseek
// 数据应用使用 JSON 规划，Web 路径发送独立的源码协议并在宿主侧校验。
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
export const llmModel = () => (llmEnabled() ? MODEL : "模型未配置");

function stripFences(text: string): string {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  return (fenced ? fenced[1] : text).trim();
}

type ChatRequest = {
  system: string;
  user: string;
  maxTokens?: number;
  timeoutMs?: number;
};

export async function chatText(args: ChatRequest, jsonMode = false): Promise<string> {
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
      ...(jsonMode ? { response_format: { type: "json_object" } } : {}),
    }),
    signal: AbortSignal.timeout(args.timeoutMs ?? 30000),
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
