import { accessProjectScope, missing } from "@/lib/session";
import { proposalEntry, verifyDebug, protection, ownedProject } from "@/lib/store";
import { buildWeb, webFiles } from "@/lib/web/build";
import { webResponse } from "@/lib/web/render";
import { buildProject, renderPreviewHtml } from "@/lib/builder";
import { generateApp } from "@/lib/codegen";
import { serveApp } from "@/lib/app-page";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string; proposalId: string }> }) {
  const { id, proposalId } = await ctx.params;
  const access = await accessProjectScope(id);
  if (!access) return missing();
  const entry = proposalEntry(id, proposalId);
  if (entry?.state !== "pending" ||
      entry.candidate.baseVersionId !== access.project.draftVersionId) return missing();
  try {
    const { spec } = entry.candidate;
    const files = spec.web ? webFiles(spec.web) : generateApp(spec);
    const artifact = await (spec.web ? buildWeb(files) : buildProject(files));
    if (proposalEntry(id, proposalId)?.state !== "pending" ||
        ownedProject(access.owner, id)?.draftVersionId !== entry.candidate.baseVersionId ||
        protection(id).revision !== (entry.candidate.ruleRevision ?? 0)) return missing();
    verifyDebug(id, entry.candidate, { files, artifact });
    if (entry.candidate.verification && entry.candidate.verification.digest !== artifact.hash) return missing();
    if (spec.web) return webResponse({ artifact, title: spec.appName, accent: spec.accent }, true);
    return serveApp(renderPreviewHtml({ artifact, title: spec.appName, accent: spec.accent,
      projectId: id, token: "", readOnly: true }), true);
  } catch {
    return new Response("候选已失效或无法加载，请返回工作台刷新。", { status: 409 });
  }
}
