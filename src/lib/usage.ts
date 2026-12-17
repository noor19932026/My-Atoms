import { inTurn } from "./agents/turn-cache";
import { llmModel, traceStep, withModelMeter } from "./llm";
import { readTransaction, uid } from "./store";
import { recordTrace, linkUsage, recordAttempt, recordTokens, turnUsage, usageIndex } from "./usage-store";
import type { TurnUsage } from "./usage-types";
import type { DesignSession } from "./design/types";
import type { DebugJob } from "./debug/types";
import type { Exchange, Run } from "./types";
import type { Proposal } from "./review";

// Metering must never turn a completed model response into a failed development request.
// A missing record is unknown, not an assertion that the provider charged zero tokens.
function track<T>(work: () => T) {
  try { return work(); }
  catch { console.warn("未能同步本轮模型用量"); }
}

export function usageTurn() {
  const turn = uid("usage_");
  let started = false;
  const pending: (() => void)[] = [];
  return {
    run<T>(work: () => T) {
      return withModelMeter(stage => {
        started = true;
        const call = uid("call_");
        track(() => recordAttempt(turn, call, stage, llmModel(stage as Parameters<typeof llmModel>[0])));
        for (const attach of pending.splice(0)) attach();
        return { id: call, record: (input, output) => {
          if (input !== null || output !== null) track(() => recordTokens(turn, call, input, output));
        } };
      }, () => inTurn(work), event => { if (started) track(() => recordTrace(turn, event)); });
    },
    link(scope: string, ref: string) {
      // A replay or a cancelled button starts no new request. Never backfill older turns with zero.
      const attach = () => { track(() => linkUsage(turn, scope, ref)); };
      if (started) attach();
      else pending.push(attach);
    },
    totals() { return started ? track(() => turnUsage(turn)) : undefined; },
  };
}

const projectKey = (id: string) => "project:" + id;
const designKey = (id: string) => "design:" + id;
const index = (scope: string) => track(() => usageIndex(scope)) ?? new Map<string, TurnUsage>();

// Project IDs and all result references here come from authorized server objects.
// Keep usage outside signed proposals, frozen plans and model prompts.
export function projectUsage(pid: string) {
  const byRef = index(projectKey(pid));
  if (byRef.size) {
    const repairs = track(() => readTransaction(sql => sql.prepare(
      "SELECT id,proposal FROM debug_jobs WHERE pid=? AND proposal IS NOT NULL").all(pid)));
    for (const job of repairs ?? []) {
      const usage = byRef.get("debug:" + job.id);
      if (usage) byRef.set("proposal:" + job.proposal, usage);
    }
  }
  return {
    byRef,
    run(run: Run): Run {
      const usage = byRef.get("run:" + run.id) ?? (run.proposalId && byRef.get("proposal:" + run.proposalId));
      return usage && run.finishedAt ? { ...run, usage } : run;
    },
    proposal(value: Proposal | null) {
      if (!value) return value;
      const usage = byRef.get("proposal:" + value.id) ?? (value.debugJobId && byRef.get("debug:" + value.debugJobId));
      return usage ? { ...value, usage } : value;
    },
    job(job: DebugJob | null) {
      const usage = job?.finishedAt && byRef.get("debug:" + job.id);
      return job && usage ? { ...job, usage } : job;
    },
  };
}

export function designUsage(session: DesignSession, turn?: ReturnType<typeof usageTurn>) {
  const scope = designKey(session.id);
  const latest = session.messages.at(-1);
  if (latest?.role === "assistant" && turn?.totals()) turn.link(scope, latest.id);
  const byRef = index(scope);
  return { ...session, messages: session.messages.map(m => {
    const usage = m.role === "assistant" && byRef.get(m.id);
    return usage ? { ...m, usage } : m;
  }) };
}

type Result = {
  project?: { id: string };
  run?: Run;
  exchange?: Exchange;
  debugJob?: DebugJob;
  proposal?: Proposal;
  usage?: TurnUsage;
};

// Called after idempotency checks. Async run/debug workers inherit this same meter.
// Their final totals are read when the job reaches its terminal state, never frozen at HTTP 202.
export async function projectTurn(pid: string | undefined, work: (linkDiscussion: (id: string) => void) => Promise<Response>, messageId?: string) {
  const turn = usageTurn();
  // Link the first model attempt before awaiting it, even if the worker later exits.
  if (pid) turn.link(projectKey(pid), messageId ? "message:" + messageId : uid("trace:"));
  const response = await turn.run(async () => {
    const start = Date.now();
    try {
      const result = await work(id => {
        if (pid) turn.link(projectKey(pid), "exchange:" + id);
      });
      traceStep("REQUEST", result.ok ? "responded" : "rejected", { http: result.status, ms: Date.now() - start });
      return result;
    } catch (error) {
      traceStep("REQUEST", "exception", { ms: Date.now() - start });
      throw error;
    }
  });
  if (!response.headers.get("content-type")?.includes("application/json")) return response;
  const data = await response.clone().json().catch(() => null) as Result | null;
  if (!data || typeof data !== "object") return response;
  const scope = pid ?? data.project?.id;
  const usage = turn.totals();
  if (scope && response.ok) {
    const key = projectKey(scope);
    if (data.run?.id) turn.link(key, "run:" + data.run.id);
    if (data.debugJob?.id && !data.debugJob.finishedAt) turn.link(key, "debug:" + data.debugJob.id);
    if (data.exchange?.id && usage) turn.link(key, "exchange:" + data.exchange.id);
    if (data.proposal?.id && usage) turn.link(key, "proposal:" + data.proposal.id);
  }
  if (!usage || data.run || data.debugJob) return response;
  if (data.exchange) data.exchange.usage = usage;
  else if (data.proposal) data.proposal.usage = usage;
  else data.usage = usage;
  return Response.json(data, { status: response.status, headers: response.headers });
}

export function readOnlyUsage(taskId: string) {
  return index("agent:" + taskId).get("request");
}
