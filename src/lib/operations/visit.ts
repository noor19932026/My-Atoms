import { cookies } from "next/headers";
import { randomBytes } from "node:crypto";
import { basePath } from "@/lib/app-path";
import { agentTransaction,digest,sharedDemo } from "@/lib/store";
import { enabled } from "@/lib/operations/access";
import { author,editorAccess } from "@/lib/session";
export async function visit(req:Request,page:string,slug?:string,livePid?:string) {
  if (!enabled() || req.headers.get("dnt")==="1") return;
  const jar=await cookies();
  let raw=jar.get("atoms_visit")?.value;
  if (!raw || !/^[a-f0-9]{48}$/.test(raw)) {
    raw=randomBytes(24).toString("hex");
    jar.set("atoms_visit",raw,{path:basePath||"/",httpOnly:true,sameSite:"lax",maxAge:30*86400,
      secure:req.headers.get("x-forwarded-proto")==="https" || new URL(req.url).protocol==="https:"});
  }
  const owner=sharedDemo()?null:await author()||null;
  const access=await editorAccess();
  const device=digest("visits:"+raw);
  agentTransaction(db=>{
    const project=typeof slug==="string" && /^[\w-]{1,100}$/.test(slug) &&
      db.prepare("SELECT id FROM projects WHERE slug=? AND (owner=? OR ?=1)").get(slug,owner,Number(sharedDemo()));
    db.prepare("INSERT INTO ops_visits(at,device,owner,page,access,pid) VALUES(?,?,?,?,?,?)")
      .run(Date.now(),device,owner,page,access,livePid ?? (project?project.id:null));
    db.prepare("DELETE FROM ops_visits WHERE at<?").run(Date.now()-90*86400000);
  });
}
