import type { DatabaseSync } from "node:sqlite";
import { agentTransaction, readTransaction, StaleReview } from "../store";
import { clean } from "./policy";
import { shortText } from "../agents/sources";
import { traceStep } from "../llm";

export const groups = ["requirements","decisions","behavior","preferences"] as const;
type Items = Record<typeof groups[number], string>;

// Follow the restored snapshot, never the discarded branch. A blank revision explicitly clears inherited notes.
function read(db: DatabaseSync, pid: string, base: string) {
  const row = db.prepare(`WITH RECURSIVE chain(id,n) AS (
    VALUES(?,0) UNION ALL
    SELECT coalesce(json_extract(v.summary,'$.restoredFrom'),json_extract(v.summary,'$.parentVersionId')),n+1
      FROM versions v JOIN chain c ON c.id=v.id WHERE v.pid=? AND n<512 AND json_valid(v.summary))
    SELECT m.base,m.revision,m.body FROM chain c JOIN project_memory m ON m.base=c.id AND m.pid=?
      ORDER BY n LIMIT 1`).get(base,pid,pid);
  const items = row ? JSON.parse(String(row.body)) as Items : {requirements:"",decisions:"",behavior:"",preferences:""};
  return { items, revision: Number(row?.revision ?? 0), origin: String(row?.base ?? base) };
}

export function memory(pid:string, base:string) {
  return readTransaction(db=>read(db,pid,base));
}

export function saveMemory(pid:string, base:string, revision:number, input:unknown) {
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).length!==groups.length) return;
  const items = {} as Items;
  for (const k of groups) {
    const value = (input as Items)[k];
    if (typeof value!=="string" || value.length>600 || clean(value.trim())!==value.trim() ||
      /\x60\x60\x60|(?:^|\s)(?:password|token|api[_ -]?key|密码|密钥)\s*[:=]/i.test(value)) return;
    items[k]=value.trim();
  }
  return agentTransaction(db=>{
    if (!db.prepare("SELECT 1 FROM projects WHERE id=? AND json_extract(body,'$.draftVersionId')=?").get(pid,base)
      || read(db,pid,base).revision!==revision) throw new StaleReview();
    db.prepare(`INSERT INTO project_memory(pid,base,revision,body) VALUES(?,?,?,?)
      ON CONFLICT(pid,base) DO UPDATE SET body=excluded.body,revision=excluded.revision`)
      .run(pid,base,revision+1,JSON.stringify(items));
    return read(db,pid,base);
  });
}

export function memoryHints(pid:string, base:string, compact=false) {
  const {items}=memory(pid,base);
  const notes=Object.fromEntries(groups.filter(k=>items[k]).map(k=>[k,compact?shortText(items[k],120):clean(items[k])]));
  if (!Object.keys(notes).length) return;
  traceStep("MEMORY","loaded",{count:Object.keys(notes).length});
  return notes;
}

export function recentOutcome(pid:string,base:string) {
  const last=readTransaction(db=>db.prepare(`SELECT status,prompt,reply FROM workspace_messages
    WHERE pid=? AND base=? AND finished IS NOT NULL AND id NOT LIKE 'rejected_%' ORDER BY started DESC,rowid DESC LIMIT 1`).get(pid,base));
  if (!last || Number(last.status)<400) return;
  return { request:shortText(last.prompt,160), error:shortText(last.reply,160), applied:false };
}
