import { allowedOrigin, missing } from "@/lib/session";
import { enabled } from "@/lib/operations/access";
import { visit } from "@/lib/operations/visit";

export async function POST(req:Request) {
  if (!enabled() || !allowedOrigin(req) || !req.headers.get("content-type")?.startsWith("application/json")) return missing();
  const body=await req.json().catch(()=>null);
  if (!["home","workspace","resources","other"].includes(body?.page)) return missing();
  await visit(req,body.page,body.slug);
  return new Response(null,{status:204});
}
