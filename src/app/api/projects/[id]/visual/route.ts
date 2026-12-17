import { accessProjectScope, missing } from "@/lib/session";
import { digest, getArtifact, getVersion, ownedProject, reserveRequest, uid } from "@/lib/store";
import { capturePreview, type CapturedPreview } from "@/lib/qa/debug";
import { analyzeVisual, authorizeVisualImages, selectionOf, visualRequest, VisualError } from "@/lib/visual";
import { liveSelection } from "@/lib/live-selection";
import { sourceHints } from "@/lib/qa/source-hints";
import { issueLiveContext, issueVisualContext, revokeVisualCapture } from "@/lib/agents/visual";
import { projectTurn } from "@/lib/usage";
import { visionStatus } from "@/lib/llm";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };
type Shot = { page: CapturedPreview; owner: string; pid: string; version: string; viewport: string; expires: number };
const shots = new Map<string, Shot>();
const busy = new Set<string>();
const response = (data: object, status = 200) => Response.json(data,
  { status, headers: { "Cache-Control": "private, no-store" } });
const stale = () => response({ error: "草稿已切换或截图已过期，请刷新截图。" }, 409);

function discard(captureId: string) {
  const shot = shots.get(captureId);
  if (shot) revokeVisualCapture(shot.pid, captureId);
  shots.delete(captureId);
}

export async function GET(req: Request, ctx: Context) {
  const { id } = await ctx.params;
  const scope = await accessProjectScope(id, req);
  if (!scope) return missing();
  const params = new URL(req.url).searchParams;
  const version = params.get("versionId");
  const viewport = params.get("viewport");
  if (!version || version !== scope.project.draftVersionId) return stale();
  if (viewport !== "desktop" && viewport !== "mobile") return response({ error: "请指定桌面或手机预览。" }, 400);
  const snapshot = getVersion(id, version);
  const artifact = snapshot && getArtifact(id, snapshot.artifactHash);
  if (!snapshot || !artifact || digest(JSON.stringify(snapshot.files)) !== artifact.hash) return stale();
  if (busy.has(id) || busy.size >= 2) return response({ error: "正在获取预览，请稍后再试。" }, 429);
  busy.add(id);
  try {
    const page = await capturePreview({ spec: snapshot.spec, artifact, viewport, signal: req.signal, timeoutMs: 30000 });
    if (ownedProject(scope.owner, id)?.draftVersionId !== version) return stale();
    for (const [key, prior] of shots) if (prior.pid === id) discard(key);
    while (shots.size >= 12) discard(shots.keys().next().value!);
    const captureId = uid("shot_");
    const ttl = 300000;
    shots.set(captureId, { page, owner: scope.owner, pid: id, version, viewport, expires: Date.now() + ttl });
    setTimeout(() => discard(captureId), ttl).unref();
    return response({ ...page, versionId: version, captureId, vision: visionStatus().enabled });
  } catch {
    return response({ error: "未能取得隔离预览截图。请检查浏览器运行环境，或直接描述现象。" }, 503);
  } finally { busy.delete(id); }
}

async function body(req: Request) {
  if (!req.body || !req.headers.get("content-type")?.startsWith("application/json")) return;
  const reader = req.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if ((size += value.byteLength) > 2850000) {
      await reader.cancel();
      throw new VisualError(413, "截图过大，请选择 2 MiB 以内的图片。");
    }
    parts.push(value);
  }
  try { return JSON.parse(Buffer.concat(parts).toString("utf8")); } catch { return; }
}

export async function POST(req: Request, ctx: Context) {
  const { id } = await ctx.params;
  return projectTurn(id, () => inspect(req, ctx));
}

async function inspect(req: Request, ctx: Context) {
  const { id } = await ctx.params;
  const scope = await accessProjectScope(id, req);
  if (!scope) return missing();
  if (busy.has(id) || busy.size >= 2) return response({ error: "视觉分析繁忙，请稍后再试。" }, 429);
  busy.add(id);
  try {
    const input = await body(req);
    if (input?.kind === "live") {
      const live = liveSelection.safeParse(input);
      if (!live.success) return response({ error: "请在当前预览中重新点选元素。" }, 400);
      if (live.data.versionId !== scope.project.draftVersionId) return stale();
      const version = getVersion(id, live.data.versionId);
      if (!version) return stale();
      return response(issueLiveContext({ pid: id, owner: scope.owner }, live.data, sourceHints(version.spec.web)));
    }
    const parsed = visualRequest.safeParse(input);
    if (!parsed.success) return response({ error: "请重新选择截图和区域。" }, 400);
    const data = parsed.data;
    const shot = shots.get(data.captureId);
    if (!shot || shot.pid !== id || shot.owner !== scope.owner || shot.expires <= Date.now() ||
        shot.version !== scope.project.draftVersionId || shot.version !== data.versionId || shot.viewport !== data.viewport)
      return stale();
    selectionOf(shot.page, data);
    if (authorizeVisualImages(data)) {
      const limit = reserveRequest(scope.owner, true);
      if (limit) return response({ error: limit }, 429);
    }
    revokeVisualCapture(id, data.captureId);
    const current = () => {
      if (shots.get(data.captureId) !== shot || shot.expires <= Date.now() ||
          ownedProject(scope.owner, id)?.draftVersionId !== shot.version)
        throw new VisualError(409, "草稿或截图已变化，请重新截图。");
    };
    const result = await analyzeVisual(shot.page, data, req.signal, current);
    current();
    const visualContext = issueVisualContext({ pid: id, owner: scope.owner }, shot.page, data, result, shot.expires);
    return response({ ...result, visualContext });
  } catch (error) {
    if (error instanceof VisualError) return response({ error: error.message }, error.status);
    return response({ error: "无法分析当前页面，请稍后再试。" }, 503);
  } finally { busy.delete(id); }
}
