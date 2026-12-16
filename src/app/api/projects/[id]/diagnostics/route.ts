import { projectTurn } from "@/lib/usage";
import { accessProjectScope, missing } from "@/lib/session";
import { diagnostics, getVersion, ownedProject, ProtectionError, recordDiagnostic, reserveRequest, saveExchange, StaleReview, uid } from "@/lib/store";
import { previewFinding, previewRuntimeFinding } from "@/lib/diagnosis";
import { projectEvidence } from "@/lib/debug/evidence";
import { chatJson, llmEnabled } from "@/lib/llm";
import { features } from "@/lib/features";
import { diagnosticContext } from "@/lib/context/project";
import { proposeRepair, RepairFailure } from "@/lib/web/repair";

export const runtime = "nodejs";

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const scope = await accessProjectScope(id);
  if (!scope || !features().diagnostics) return missing();
  const { project, owner } = scope;
  const version = new URL(req.url).searchParams.get("versionId");
  if (!version) return Response.json({ error: "请指定草稿版本" }, { status: 400 });
  if (version !== project.draftVersionId) return Response.json({ error: "预览版本已变化" }, { status: 409 });
  return Response.json({ evidence: projectEvidence(project, owner, version) },
    { headers: { "cache-control": "private, no-store" } });
}

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return projectTurn(id, () => diagnose(req, ctx));
}

async function diagnose(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const scope = await accessProjectScope(id, req);
  if (!scope || !features().diagnostics) return missing();
  const { project, owner } = scope;
  const raw = await req.text();
  if (Buffer.byteLength(raw) > 16_384) return Response.json({ error: "诊断请求过长" }, { status: 413 });
  let body;
  try { body = JSON.parse(raw); }
  catch { return Response.json({ error: "诊断请求格式无效" }, { status: 400 }); }
  if (body?.action === "repair") {
    try {
      const proposal = await proposeRepair(project, owner, body);
      return Response.json({ proposal }, { headers: { "cache-control": "private, no-store" } });
    } catch (error) {
      if (error instanceof RepairFailure) return Response.json({ error: error.message }, { status: error.status });
      if (error instanceof StaleReview || error instanceof ProtectionError)
        return Response.json({ error: error.message }, { status: 409 });
      return Response.json({ error: "无法生成修复方案，请刷新工作台核对当前草稿后重试。" }, { status: 503 });
    }
  }
  if (body?.action === "report" || body?.action === "runtime-report") {
    if (!project.draftVersionId || body.versionId !== project.draftVersionId) {
      return Response.json({ error: "预览版本已变化" }, { status: 409 });
    }
    if (body.action === "report" && (!Number.isInteger(body.status) || ![-1, 0, 400, 401, 404, 409, 413, 429, 500, 502, 503, 504].includes(body.status))) {
      return Response.json({ error: "未知诊断类别" }, { status: 400 });
    }
    if (ownedProject(owner, id)?.draftVersionId !== body.versionId)
      return Response.json({ error: "预览版本已变化" }, { status: 409 });
    const item = body.action === "runtime-report"
      ? previewRuntimeFinding(body.versionId, body.kind, body.frames, getVersion(id, body.versionId)?.files ?? {})
      : previewFinding(body.status, body.versionId, body.reason);
    if (!item) return Response.json({ error: "未知预览日志类别" }, { status: 400 });
    const last = diagnostics(id)[0];
    if (!last || last.evidence !== item.evidence || last.action !== item.action || last.versionId !== item.versionId || item.ts - last.ts > 5000) {
      recordDiagnostic(id, item);
    }
    return Response.json({ diagnostics: diagnostics(id) });
  }
  const item = diagnostics(id).find(d => d.id === body?.diagnosticId);
  if (!item) return missing();
  const { prefix, caution } = diagnosticContext(project, item);
  const contextualize = (text: string) => [caution, text].filter(Boolean).join("\n");
  if (body.action === "cite") {
    saveExchange(id, { id: uid("msg_"), ts: Date.now(), kind: "answer", baseVersionId: project.draftVersionId,
      prompt: "查看诊断 · " + item.title,
      text: contextualize(prefix + item.stage + " · " + item.evidence + "\n" + item.action) });
    return Response.json({ cited: true });
  }
  if (body.action !== "explain") return missing();
  const local = { text: contextualize(item.action), source: "本地诊断" };
  if (!llmEnabled()) return Response.json(local);
  const limit = reserveRequest(owner, true);
  if (limit) return Response.json({ error: limit }, { status: 429 });
  try {
    // 只发服务端生成的分类和脱敏证据，不接受客户端提供的提示词。
    const output = await chatJson({
      system: "你是应用排错助手。只返回 JSON 对象，text 为不超过 160 字的中文排查建议。区分已知现象和可能原因，列出在工作台中可以验证的操作。不可声称已经修复，不建议清空数据。",
      user: JSON.stringify({ stage: item.stage, code: item.code, evidence: item.evidence, action: item.action }),
      stage: "DIAGNOSTICS",
    }) as { text?: string };
    if (typeof output?.text === "string" && output.text.trim()) {
      return Response.json({ text: contextualize(output.text.trim().slice(0, 400)), source: "模型建议" });
    }
  } catch { /* 使用已有的本地诊断，不向浏览器转发供应商异常 */ }
  return Response.json({ ...local, source: "模型不可用 · 本地诊断" });
}
