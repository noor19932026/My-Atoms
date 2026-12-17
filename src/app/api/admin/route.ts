import { cookies } from "next/headers";
import { adminCookie,adminSession,disableInvite,enabled,issueInvite,sessionSeconds,signIn,signOut } from "@/lib/operations/access";
import { report,timeline } from "@/lib/operations/report";
import { allowedOrigin,missing } from "@/lib/session";
import { basePath } from "@/lib/app-path";
import { inviteRequired } from "@/lib/store";
export const dynamic="force-dynamic";
const send=(data:object,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
export async function GET(req:Request) {
  if (!enabled()) return missing();
  if (!adminSession(req)) return send({error:"请登录管理后台。"},401);
  const params=new URL(req.url).searchParams;
  const turn=params.get("turn");
  if (turn) return send({events:timeline(turn)});
  const days=Number(params.get("days"));
  return send(report([1,7,30].includes(days)?days:7));
}
export async function POST(req:Request) {
  if (!enabled() || !allowedOrigin(req) || !req.headers.get("content-type")?.startsWith("application/json")) return missing();
  const body=await req.json().catch(()=>null);
  const error=()=>send({error:"请核对参数或刷新页面。"},400);
  if (body?.action==="login" || body?.action==="logout") {
    const login=body.action==="login";
    const token=login?signIn(body.key):"";
    if (login && !token) return send({error:"密钥无效或尝试过于频繁。"},401);
    if (!login) signOut(req);
    (await cookies()).set(adminCookie,token??"",{httpOnly:true,sameSite:"strict",maxAge:login?sessionSeconds:0,
      path:basePath+"/api/admin",secure:req.headers.get("x-forwarded-proto")==="https" || new URL(req.url).protocol==="https:"});
    return send({ok:true});
  }
  if (!adminSession(req)) return send({error:"请重新登录。"},401);
  if (body?.action==="issue" && inviteRequired()) {
    const code=issueInvite(body.days,body.quota);
    return code?send({code}):error();
  }
  if (body?.action==="disable" && typeof body.id==="string" && disableInvite(body.id)) return send({ok:true});
  return error();
}
