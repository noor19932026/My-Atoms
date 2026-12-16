import { cookies } from "next/headers";
import { basePath } from "@/lib/app-path";
import { allowedOrigin, editorAccess } from "@/lib/session";
import { inviteCookie, inviteSeconds, redeem } from "@/lib/invite";

export const dynamic = "force-dynamic";
const reply = (data: object, status = 200) =>
  Response.json(data, { status, headers: { "Cache-Control": "private, no-store" } });

export async function GET() {
  return reply({ access: await editorAccess() });
}

export async function POST(req: Request) {
  if (!allowedOrigin(req) || !req.headers.get("content-type")?.startsWith("application/json"))
    return reply({ error: "请从本站提交邀请码。" }, 403);
  const raw = await req.text();
  if (raw.length > 512) return reply({ error: "邀请码格式不正确。" }, 400);
  let data;
  try { data = JSON.parse(raw); } catch { return reply({ error: "请检查输入。" }, 400); }
  const leave = data?.action === "logout";
  const ticket = leave ? "" : redeem(data?.code);
  if (!leave && !ticket) return reply({ error: "邀请码无效或已撤销，请核对后重试。" }, 403);
  (await cookies()).set(inviteCookie, ticket ?? "", {
    path: basePath || "/", sameSite: "lax", httpOnly: true, maxAge: leave ? 0 : inviteSeconds,
    secure: req.headers.get("x-forwarded-proto") === "https" || new URL(req.url).protocol === "https:",
  });
  return reply({ ok: true });
}
