import { statfsSync, statSync } from "node:fs";
import { join } from "node:path";
import { cpus, freemem, totalmem } from "node:os";
import { browserUsage } from "../qa/browser";
import { readTransaction, inviteRequired, sharedDemo } from "../store";
import { milestone } from "../chat/progress";

const minute=60000;
const day=86400000;
const percentile=(rows:number[],q:number)=>rows.length?rows[Math.ceil(rows.length*q)-1]:null;

export function timeline(turn:string) {
  if (!/^usage_[a-f0-9]{32}$/.test(turn)) return [];
  return readTransaction(db=>db.prepare(`SELECT t.at,t.stage,t.outcome,t.details,c.input_tokens,c.output_tokens
    FROM turn_trace t LEFT JOIN turn_usage_calls c ON c.turn=t.turn AND c.call=t.call
    WHERE t.turn=? ORDER BY t.seq LIMIT 500`).all(turn).map(row=>{
      const d=JSON.parse(String(row.details));
      const stage=String(row.stage), result=String(row.outcome);
      return [Number(row.at),stage,result,milestone(stage,result,d,row.input_tokens as number,row.output_tokens as number) ?? d.field ?? "",
        d.http ?? null,d.ms ?? null];
    }));
}
export function report(days:number) {
  const now=Date.now(), since=now-days*day;
  const root=process.env.ATOMS_DATA_DIR || ".data";
  let prices:Record<string,{input:number;output:number}>={};
  try { prices=JSON.parse(process.env.ATOMS_MODEL_PRICES || "{}") ?? {}; } catch { /* Show missing rates. */ }
  const disk=statfsSync(root);
  const stats=readTransaction(db=>{
    const one=(q:string,...args:(string|number)[])=>Number(db.prepare(q).get(...args)?.n ?? 0);
    const all=(q:string,...args:(string|number)[])=>db.prepare(q).all(...args);
    const traffic=all("SELECT CAST((at-?)/? AS INTEGER) bucket,count(*) hits,count(DISTINCT device) people FROM ops_visits WHERE at>=? GROUP BY bucket ORDER BY bucket",since,days===1?60*minute:day,since);
    const models=all(`SELECT coalesce(m.model,'历史未标记') model,c.stage,count(*) calls,sum(c.input_tokens) input,
      sum(c.output_tokens) output,sum(c.input_tokens IS NULL OR c.output_tokens IS NULL) missing,
      sum(CASE WHEN r.outcome IS NOT NULL AND r.outcome!='received' THEN 1 ELSE 0 END) errors
      FROM turn_usage_calls c LEFT JOIN ops_models m ON c.call=m.call
      LEFT JOIN turn_trace s ON c.turn=s.turn AND c.call=s.call AND s.outcome='sent'
      LEFT JOIN turn_trace r ON c.turn=r.turn AND c.call=r.call AND r.outcome!='sent'
      WHERE coalesce(m.at,s.at)>=? GROUP BY model,c.stage ORDER BY calls DESC`,since);
    const users=all(`SELECT substr(device,1,12) device,count(*) hits,count(distinct pid) projects,
      max(at) last,max(access='editor') editor,substr(max(owner),1,12) owner
      FROM ops_visits WHERE at>=? GROUP BY device ORDER BY last DESC LIMIT 200`,since);
    const projects=all(`SELECT substr(p.owner,1,12) owner,substr(json_extract(p.body,'$.name'),1,64) title,
      p.slug,(SELECT count(*) FROM versions WHERE pid=p.id) versions,
      (SELECT count(*) FROM deployments WHERE pid=p.id) publications,
      (SELECT max(started) FROM workspace_messages WHERE pid=p.id) last,
      (SELECT count(distinct l.turn) FROM turn_usage_links l WHERE scope='project:'||p.id) turns
      ,(SELECT count(*) FROM ops_visits v WHERE v.pid=p.id AND v.page='published' AND v.at>=?) publishedViews,
      (SELECT count(*) FROM turn_usage_calls c WHERE c.turn IN (SELECT turn FROM turn_usage_links WHERE scope='project:'||p.id)) requests
      FROM projects p WHERE json_valid(p.body) ORDER BY last DESC LIMIT 200`,since);
    const outcomes = all(`SELECT CASE WHEN m.finished IS NULL THEN CASE WHEN m.started<? THEN '中断' ELSE '进行中' END
      WHEN m.status>=400 THEN '未完成'
      WHEN json_extract(d.body,'$.status') IN ('cancelled','superseded') OR json_extract(r.body,'$.status')='cancelled' THEN '取消或替换'
      WHEN json_extract(d.body,'$.status') IN ('failed','needs_review','timed_out','not_reproduced')
        OR json_extract(r.body,'$.status')='failed' THEN '未完成'
      WHEN (d.id IS NOT NULL AND json_extract(d.body,'$.finishedAt') IS NULL) OR r.active=1 THEN '进行中'
      WHEN p.state='pending' OR json_extract(d.body,'$.status')='pending_confirmation' THEN '待确认'
      WHEN p.state IN ('cancelled','replaced') THEN '取消或替换'
      ELSE '已返回结果' END AS label,count(*) AS n
      FROM workspace_messages m LEFT JOIN debug_jobs d ON d.pid=m.pid AND m.ref='debug:'||d.id
      LEFT JOIN proposals p ON p.pid=m.pid AND m.ref='proposal:'||p.id
      LEFT JOIN runs r ON r.pid=m.pid AND m.ref='run:'||r.id WHERE m.started>=? GROUP BY label`,now-25*minute,since);
    const times=all(`SELECT coalesce(json_extract(d.body,'$.finishedAt'),json_extract(r.body,'$.finishedAt'),m.finished)-m.started ms
      FROM workspace_messages m LEFT JOIN debug_jobs d ON d.pid=m.pid AND m.ref='debug:'||d.id
      LEFT JOIN runs r ON r.pid=m.pid AND m.ref='run:'||r.id
      WHERE m.started>=? AND m.finished IS NOT NULL AND (d.id IS NULL OR json_extract(d.body,'$.finishedAt') IS NOT NULL)
        AND (r.id IS NULL OR json_extract(r.body,'$.finishedAt') IS NOT NULL) ORDER BY ms`,since).map(t=>Number(t.ms));
    const attempts=all(`SELECT t.turn,min(t.at) started,max(t.at) updated,sum(t.outcome='sent') calls,
      sum(t.outcome IN ('timeout','http_error','network_error','invalid_json','invalid_schema','tool_failed','failed','rejected','exception','truncated','invalid_envelope','empty_response')) errors,
      max(CASE WHEN t.stage='ROUTE' THEN t.outcome END) route,
      (SELECT stage||' / '||outcome FROM turn_trace WHERE turn=t.turn ORDER BY seq DESC LIMIT 1) latest
      FROM turn_trace t WHERE t.at>=? GROUP BY t.turn ORDER BY updated DESC LIMIT 200`,since);
    const active=all(`SELECT '构建' kind,substr(pid,1,10) project,json_extract(body,'$.status') status,heartbeat_ms at FROM runs WHERE active=1
      UNION ALL SELECT '准备候选',substr(p.pid,1,10),coalesce(json_extract(d.body,'$.status'),'running'),p.expires
        FROM web_preparations p LEFT JOIN debug_jobs d ON d.preparation=p.id WHERE p.expires>?`,now);
    const notices=all(`SELECT stage,outcome,count(*) n,max(at) last FROM turn_trace WHERE at>=? AND outcome IN
      ('timeout','network_error','invalid_schema','invalid_json','http_error','failed','tool_failed','invalid_envelope','empty_response','rejected','exception','cancelled','truncated','repeated_failure','no_new_evidence')
      GROUP BY stage,outcome ORDER BY n DESC`,since);
    const byModel=models.map(row=>{
      const price=prices[String(row.model)];
      const cost=price && [price.input,price.output].every(p=>Number.isFinite(p) && p>=0) && !row.missing ?
        (Number(row.input)*price.input+Number(row.output)*price.output)/1000000:null;
      return {...row,cost};
    });
    return {traffic,outcomes,models:byModel,users,projects,attempts,active,notices,
      total:one("SELECT count(*) n FROM projects"),
      views:one("SELECT count(*) n FROM ops_visits WHERE at>=?",since),
      visitors:one("SELECT count(DISTINCT device) n FROM ops_visits WHERE at>=?",since),
      online:one("SELECT count(DISTINCT device) n FROM ops_visits WHERE at>=?",now-15*minute),
      pages:all("SELECT page,count(*) n FROM ops_visits WHERE at>=? GROUP BY page ORDER BY n DESC",since),
      p50:percentile(times,.5), p95:percentile(times,.95),samples:times.length,
      invites:all("SELECT id,label,created,expires,quota,uses,disabled FROM ops_invites ORDER BY created DESC LIMIT 200"),
      audit:all("SELECT event,at,subject FROM ops_audit WHERE at>=? ORDER BY seq DESC LIMIT 200",since)};
  });
  return {...stats,now,days,shared:sharedDemo(),inviteRequired:inviteRequired(),
    host:{cores:cpus().length,memory:totalmem(),free:freemem(),rss:process.memoryUsage().rss,
      disk:disk.bavail*disk.bsize,db:statSync(join(root,"platform.sqlite")).size,
      concurrency:Number(process.env.ATOMS_CONCURRENCY)||null,browser:browserUsage(),uptime:Math.round(process.uptime())}};
}
