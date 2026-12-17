import { agentTransaction, readTransaction, uid } from "../store";
import { projectTurn } from "../usage";
import type { ChatLine } from "../types";
import type { TurnUsage } from "../usage-types";

const lease = 25 * 60_000;
export const messageKey = (value: unknown) => typeof value === "string" && /^[\w-]{1,100}$/.test(value) ? value : uid("turn_");

// Conversation history is independent of version changes, answer evidence and short-term memory.
export async function recordMessage(pid: string, base: string | undefined, id: string, prompt: string,
  work: Parameters<typeof projectTurn>[1]) {
  const inserted = agentTransaction(sql => sql.prepare(`INSERT OR IGNORE INTO workspace_messages
    (pid,id,base,prompt,started) VALUES(?,?,?,?,?)`).run(pid,id,base ?? null,prompt,Date.now()).changes);
  if (!inserted) return projectTurn(pid, work);
  function end(status: number, reply: string, ref?: string) {
    agentTransaction(sql => sql.prepare(`UPDATE workspace_messages SET finished=?,status=?,reply=?,ref=?
      WHERE pid=? AND id=? AND finished IS NULL`).run(Date.now(), status, reply, ref ?? null, pid, id));
  }
  try {
    const response = await projectTurn(pid, work, id);
    const data = await response.clone().json().catch(() => ({}));
    const ref = data.debugJob?.id ? "debug:" + data.debugJob.id : data.run?.id ? "run:" + data.run.id :
      data.exchange?.id ? "exchange:" + data.exchange.id : data.proposal?.id ? "proposal:" + data.proposal.id : undefined;
    const text = data.error || data.exchange?.text || data.debugJob?.message || data.proposal?.verification?.message ||
      data.proposal?.changes?.map((c: { label: string }) => c.label).join("、") ||
      (data.protection ? "已整理保护规则，请在保护面板核对。" : response.ok ? "请求已受理。" : "本次请求未能完成。");
    end(response.status, typeof text === "string" ? text : "未收到有效回复。", ref);
    return response;
  } catch (error) {
    end(500, "平台处理时发生异常，未取得完整回复。请核对当前草稿后重试。");
    throw error;
  }
}

export function journal(pid: string, usage?: Map<string, TurnUsage>) {
  return readTransaction(sql => {
    const turns: { ts: number; lines: ChatLine[] }[] = [];
    const originals = new Map<string, { prompt: string; ts: number; progressRef: string }>();
    const rows = sql.prepare(`SELECT m.*,p.state AS proposalState,p.run AS applied
      FROM workspace_messages m LEFT JOIN proposals p ON p.pid=m.pid AND m.ref='proposal:'||p.id
      WHERE m.pid=? ORDER BY m.started,m.rowid`).all(pid);
    for (const row of rows) {
      const ref = String(row.ref ?? "");
      const prompt = String(row.prompt), ts = Number(row.started);
      const progressRef = "message:" + row.id;
      if (ref) originals.set(ref, { prompt, ts, progressRef });
      if (ref && !ref.startsWith("proposal:")) continue;
      if (row.applied) {
        originals.set("run:" + row.applied, { prompt, ts, progressRef });
        continue;
      }
      const finishedAt = row.finished ? Number(row.finished) : undefined;
      const waiting = !finishedAt && ts + lease > Date.now();
      const rejected = !waiting && (!finishedAt || Number(row.status) >= 400);
      const id = String(row.id);
      const journal: ChatLine["journal"] = { id, state: waiting ? "waiting" : rejected ? "failed" : "done" };
      const text = waiting ? "服务端已受理，正在同步执行进度。" : !finishedAt ?
        "处理已中断，未收到完成记录。请核对当前版本后重试。" :
        (row.proposalState === "cancelled" ? "方案已取消。" : "") + String(row.reply);
      turns.push({ ts, lines: [{ role:"me", text:prompt, journal }, { role:"ai", text, journal, progressRef, finishedAt,
        durationMs: finishedAt ? finishedAt-ts : undefined, usage:usage?.get("message:" + id) }] });
    }
    // Read the final job state, not the initial HTTP acknowledgement. This also recovers older debug records.
    for (const row of sql.prepare(`SELECT d.id,d.request_key,d.proposal,p.run,
      json_extract(d.body,'$.prompt') AS prompt,json_extract(d.body,'$.startedAt') AS started,
      json_extract(d.body,'$.finishedAt') AS finished,json_extract(d.body,'$.message') AS message,
      json_extract(d.body,'$.status') AS state FROM debug_jobs d LEFT JOIN proposals p ON p.id=d.proposal AND p.pid=d.pid
      WHERE d.pid=? AND json_valid(d.body)`).all(pid)) {
      const ref = "debug:" + row.id;
      const prior = originals.get(ref);
      const ts = prior?.ts ?? Number(row.started);
      const prompt = prior?.prompt ?? String(row.prompt ?? "");
      if (!prompt || !ts) continue;
      if (row.run) { originals.set("run:" + row.run, { prompt, ts, progressRef:ref }); continue; }
      if (!row.finished) continue;
      const failed = ["failed","timed_out","needs_review","not_reproduced"].includes(String(row.state));
      const journal: ChatLine["journal"] = { id:String(row.request_key), debugId:String(row.id), state:failed ? "failed" : "done" };
      turns.push({ ts, lines: [{role:"me", text:prompt, journal}, {role:"ai", journal, progressRef:ref,
        text:String(row.message || "调试已结束。"), finishedAt:Number(row.finished),
        durationMs: Number(row.finished)-ts, usage:usage?.get(ref) }] });
    }
    for (const row of sql.prepare(`SELECT a.id,a.received,a.task_id,json_extract(a.body,'$.text') prompt,
      coalesce(json_extract(a.snapshot,'$.result.text'),json_extract(a.snapshot,'$.summary')) reply,
      json_extract(a.snapshot,'$.terminal') state,(SELECT MAX(json_extract(e.body,'$.at')) FROM agent_events e
        WHERE e.task_id=a.task_id) finished FROM agent_requests a JOIN projects p ON p.id=a.pid
      WHERE a.pid=? AND a.actor=p.owner AND a.owner=p.owner AND a.lease IS NULL
        AND json_valid(a.body) AND json_valid(a.snapshot)`).all(pid)) {
      if (!row.prompt || !row.reply) continue;
      const journal: ChatLine["journal"] = { id:String(row.id),
        state:["completed","waiting_for_user"].includes(String(row.state)) ? "done":"failed" };
      turns.push({ts:Number(row.received), lines:[{role:"me",text:String(row.prompt),journal},
        {role:"ai",text:String(row.reply),finishedAt:Number(row.finished ?? row.received),journal,
          usage:usage?.get("readonly:" + row.task_id)}]});
    }
    return { turns, originals };
  });
}

export function pendingMessage(pid: string) {
  const row = readTransaction(sql => sql.prepare(`SELECT id FROM workspace_messages
    WHERE pid=? AND finished IS NULL AND started>? ORDER BY started DESC LIMIT 1`).get(pid,Date.now()-lease));
  return row ? String(row.id) : undefined;
}
