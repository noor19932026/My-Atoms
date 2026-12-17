import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { agentTransaction, digest, readTransaction } from "../store";

export const adminCookie="atoms_admin";
export const sessionSeconds=3600*8;
export const enabled=()=> (process.env.ATOMS_ADMIN_KEY?.trim().length ?? 0)>=32;
const secret=()=>process.env.ATOMS_ADMIN_KEY?.trim() ?? "";
const binding=()=>digest("admin:"+secret());
export const cookie=(req:Request,key:string)=>req.headers.get("cookie")?.split(";").map(x=>x.trim())
  .find(x=>x.startsWith(key+"="))?.slice(key.length+1) ?? "";
export function audit(db:DatabaseSync,event:string,subject="") {
  db.prepare("INSERT INTO ops_audit(at,event,subject) VALUES(?,?,?)").run(Date.now(),event,subject);
}
export function adminSession(req:Request) {
  const token=cookie(req,adminCookie);
  if (!enabled() || !/^[a-f0-9]{64}$/.test(token)) return false;
  return !!readTransaction(db=>db.prepare("SELECT 1 FROM ops_sessions WHERE token=? AND expires>? AND binding=?")
    .get(digest(token),Date.now(),binding()));
}
export function signIn(value:unknown) {
  if (!enabled() || typeof value!=="string" || value.length>512) return;
  return agentTransaction(db=>{
    const since=Date.now()-60000;
    if (Number(db.prepare("SELECT count(*) n FROM ops_audit WHERE at>? AND event='denied'").get(since)?.n)>=12) return;
    if (!timingSafeEqual(Buffer.from(digest(value)),Buffer.from(digest(secret())))) {
      audit(db,"denied");
      return;
    }
    const token=randomBytes(32).toString("hex");
    db.prepare("DELETE FROM ops_sessions WHERE expires<=? OR binding<>?").run(Date.now(),binding());
    db.prepare("INSERT INTO ops_sessions VALUES(?,?,?)").run(digest(token),Date.now()+sessionSeconds*1000,binding());
    audit(db,"login");
    return token;
  });
}
export function signOut(req:Request) {
  agentTransaction(db=>{
    db.prepare("DELETE FROM ops_sessions WHERE token=?").run(digest(cookie(req,adminCookie)));
    audit(db,"logout");
  });
}
export function issueInvite(days:number, quota:number) {
  if (!enabled() || !Number.isInteger(days) || days<1 || days>365 || !Number.isInteger(quota) || quota<1 || quota>10000) return;
  const code=randomBytes(24).toString("base64url");
  const id=randomBytes(12).toString("hex");
  agentTransaction(db=>{
    db.prepare("INSERT INTO ops_invites(id,hash,label,created,expires,quota) VALUES(?,?,?,?,?,?)")
      .run(id,digest("code:"+code),"••••"+code.slice(-4),Date.now(),Date.now()+days*86400000,quota);
    audit(db,"issued",id);
  });
  return code;
}
export function disableInvite(id:string) {
  return agentTransaction(db=>{
    if (!db.prepare("UPDATE ops_invites SET disabled=1 WHERE id=? AND disabled=0").run(id).changes) return false;
    audit(db,"revoked",id);
    return true;
  });
}

const mac=(body:string)=>createHmac("sha256",secret()).update("editor:"+body).digest("hex");
export function managedRedemption(value:string, seconds:number) {
  if (!enabled() || value.length!==32) return;
  return agentTransaction(db=>{
    const item=db.prepare(`UPDATE ops_invites SET uses=uses+1 WHERE hash=? AND expires>? AND disabled=0 AND uses<quota
      RETURNING id,expires`).get(digest("code:"+value),Date.now());
    if (!item) return;
    const body=["managed",item.id,Math.min(Number(item.expires),Date.now()+seconds*1000),randomBytes(16).toString("hex")].join(".");
    audit(db,"redeemed",String(item.id));
    return body+"."+mac(body);
  });
}
export function managedAccess(value:string) {
  if (!enabled() || !/^managed\.[a-f0-9]{24}\.\d{13}\.[a-f0-9]{32}\.[a-f0-9]{64}$/.test(value)) return false;
  const [,id,expires,,sig]=value.split(".");
  if (Number(expires)<=Date.now() || !timingSafeEqual(Buffer.from(mac(value.slice(0,-65))),Buffer.from(sig))) return false;
  return !!readTransaction(db=>db.prepare("SELECT 1 FROM ops_invites WHERE id=? AND expires>? AND disabled=0").get(id,Date.now()));
}
