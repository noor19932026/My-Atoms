import { CommunityError } from "./store";
import { RESOURCE_CATEGORIES, type ShareCommand } from "./types";

const headers = { "cache-control": "private, no-store" };
export const communityJson = (data: unknown) => Response.json(data, { headers });

export async function communityResponse(handler: () => Promise<Response>) {
  try {
    return await handler();
  } catch (error) {
    if (error instanceof CommunityError) {
      return Response.json({ error: error.message }, { status: error.status, headers });
    }
    return Response.json({ error: "暂时无法访问社区作品，请稍后重试" }, { status: 503, headers });
  }
}

export async function readBody(req: Request): Promise<Record<string, unknown>> {
  const raw = await req.text();
  if (Buffer.byteLength(raw) > 8192) throw new CommunityError(400, "请求内容过长");
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new CommunityError(400, "请求内容必须为 JSON");
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new CommunityError(400, "请求格式无效");
  return data;
}

export function textField(value: unknown, label: string, max: number, optional = false) {
  if (typeof value !== "string" || (!optional && !value.trim()) || Array.from(value.trim()).length > max) {
    throw new CommunityError(400, label + "长度应在 " + (optional ? 0 : 1) + " 至 " + max + " 个字符之间");
  }
  return value.trim();
}

export function shareCommand(body: Record<string, unknown>): ShareCommand {
  if (body.action === "unshare") {
    return { action: "unshare", expectedRevision: textField(body.expectedRevision, "分享修订编号", 128) };
  }
  if (body.action !== "share") throw new CommunityError(400, "未知分享操作");
  if (body.expectedDeploymentId === null) throw new CommunityError(409, "请先发布应用，再分享到社区");
  const category = RESOURCE_CATEGORIES.find(c => c === body.category);
  if (!category) throw new CommunityError(400, "请选择有效的作品分类");
  if (typeof body.allowRemix !== "boolean") throw new CommunityError(400, "请明确是否允许 Remix");
  return {
    action: "share",
    expectedDeploymentId: textField(body.expectedDeploymentId, "部署编号", 128),
    expectedRevision: body.expectedRevision === null ? null : textField(body.expectedRevision, "分享修订编号", 128),
    title: textField(body.title, "名称", 60),
    description: textField(body.description, "简介", 200, true),
    category, author: textField(body.author, "作者显示名", 30), allowRemix: body.allowRemix,
  };
}
