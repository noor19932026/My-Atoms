import { accessProject, author, missing } from "@/lib/session";
import { diagnostics, recordDiagnostic, reserveRequest, saveExchange, uid } from "@/lib/store";
import { previewFinding } from "@/lib/diagnosis";
import { chatJson, llmEnabled } from "@/lib/llm";

export const runtime = "nodejs";

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const project = await accessProject(id, req);
  if (!project) return missing();
  const body = await req.json().catch(() => null);
  if (body?.action === "report") {
    if (!project.draftVersionId || body.versionId !== project.draftVersionId) {
      return Response.json({ error: "预览版本已变化" }, { status: 409 });
    }
    if (!Number.isInteger(body.status) || ![-1, 0, 400, 401, 404, 409, 413, 429, 500, 502, 503, 504].includes(body.status)) {
      return Response.json({ error: "未知诊断类别" }, { status: 400 });
    }
    const item = previewFinding(body.status, body.versionId, body.reason);
    const last = diagnostics(id)[0];
    if (!last || last.evidence !== item.evidence || last.action !== item.action || last.versionId !== item.versionId || item.ts - last.ts > 5000) {
      recordDiagnostic(id, item);
    }
    return Response.json({ diagnostics: diagnostics(id) });
  }
  const item = diagnostics(id).find(d => d.id === body?.diagnosticId);
  if (!item) return missing();
  if (body.action === "cite") {
    saveExchange(id, { id: uid("msg_"), ts: Date.now(), kind: "answer", baseVersionId: project.draftVersionId,
      prompt: "查看诊断 · " + item.title,
      text: item.stage + " · " + item.evidence + "\n" + item.action +
        (item.versionId && item.versionId !== project.draftVersionId ? "\n该记录来自历史草稿，请在当前版本复测。" : "") });
    return Response.json({ cited: true });
  }
  if (body.action !== "explain") return missing();
  const local = { text: item.action, source: "本地诊断" };
  if (!llmEnabled()) return Response.json(local);
  const limit = reserveRequest(await author(), true);
  if (limit) return Response.json({ error: limit }, { status: 429 });
  try {
    // 只发服务端生成的分类和脱敏证据，不接受客户端提供的提示词。
    const output = await chatJson({
      system: "你是应用排错助手。只返回 JSON 对象，text 为不超过 160 字的中文排查建议。区分已知现象和可能原因，列出在工作台中可以验证的操作。不可声称已经修复，不建议清空数据。",
      user: JSON.stringify({ stage: item.stage, code: item.code, evidence: item.evidence, action: item.action }),
      maxTokens: 400, timeoutMs: 15000,
    }) as { text?: string };
    if (typeof output?.text === "string" && output.text.trim()) {
      return Response.json({ text: output.text.trim().slice(0, 400), source: "模型建议" });
    }
  } catch { /* 使用已有的本地诊断，不向浏览器转发供应商异常 */ }
  return Response.json({ ...local, source: "模型不可用 · 本地诊断" });
}
