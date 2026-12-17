import { z } from "zod";
import { clean } from "../context/policy";
import { validatePlan, validPlan } from "../debug/plan";
import type { DebugJob, DebugPlan, Observation } from "../debug/types";

type Task = NonNullable<DebugJob["task"]>;
type CheckResult = Pick<Observation, "id" | "status" | "expected" | "actual"> & { title?: string };
export type PartialReport = {
  passed: string[];
  failed: string[];
  unverified: string[];
  keep: string[];
  exclude: string[];
};
export type Rebuild = { plan: DebugPlan; task: Task };
export type PartialEvidence = { partial: PartialReport; rebuild?: Rebuild };

const mapping = z.array(z.object({
  quote: z.string().trim().min(1).max(240),
  checkId: z.string().regex(/^[a-zA-Z][\w-]{0,39}$/),
}).strict()).min(2).max(5);

// An acceptance model can nominate independent goals, but never report their status.
// Only isolated, separately measured initial-view targets can be split in this stage.
function independentGoals(task: Task | undefined, prompt: string, plan: DebugPlan | undefined,
  results: CheckResult[], digest?: string, proposed?: unknown): Rebuild | undefined {
  if (!task?.grounded || task.goals.length < 2 || task.layout || task.rebuildPlan ||
      !plan || !validPlan(plan) || !digest || !/^[a-f0-9]{64}$/.test(digest) ||
      plan.steps.some(step => step.action !== "wait") || results.length !== plan.checks.length) return;
  const parsed = mapping.safeParse(proposed);
  if (!parsed.success) return;
  const quotes = [...task.goals, ...task.preserve];
  if (quotes.length !== parsed.data.length || new Set(quotes).size !== quotes.length ||
      quotes.some((q, i) => !q || !prompt.includes(q) || clean(q) !== q ||
        quotes.some((other, j) => i !== j && other.includes(q)))) return;
  const byQuote = new Map(parsed.data.map(m => [m.quote, m.checkId]));
  const byCheck = new Map(results.map(r => [r.id, r]));
  const checks = plan.checks.filter(c => c.assert !== "noError");
  if (checks.length !== quotes.length || byCheck.size !== plan.checks.length ||
      new Set(byQuote.values()).size !== quotes.length || new Set(checks.map(c => c.target)).size !== checks.length ||
      plan.checks.some(c => !c.required || !byCheck.has(c.id) ||
        (c.role === "regression" && byCheck.get(c.id)?.status !== "passed"))) return;
  const keep: string[] = [];
  for (const quote of quotes) {
    const check = checks.find(c => c.id === byQuote.get(quote));
    const role = task.preserve.includes(quote) ? "regression" : "goal";
    if (!task.criteria?.some(c => c.type === (role === "goal" ? "goal" : "preserve") && c.quote === quote) ||
        !check || check.role !== role || check.target === "@page" || check.target.startsWith("@ref:") ||
        !["equals", "contains", "visible", "layout"].includes(check.assert)) return;
    const row = byCheck.get(check.id);
    if (!row?.actual.trim() || !row.expected.trim() || !["passed", "failed"].includes(row.status)) return;
    if (role === "goal" && row.status === "passed") keep.push(quote);
  }
  if (!keep.length || keep.length === task.goals.length) return;
  const keptIds = new Set(keep.map(q => byQuote.get(q)));
  // Build a new plan without modifying the old plan or inheriting the failed artifact.
  const reduced = validatePlan({
    goal: "仅复测作者选择保留的独立目标和原有必检回归", viewport: plan.viewport, steps: plan.steps,
    checks: plan.checks.filter(c => c.role === "regression" || keptIds.has(c.id)),
  });
  return { plan: reduced, task: {
    grounded: true, goals: keep, preserve: [...task.preserve], presentation: task.presentation,
    criteria: task.criteria?.filter(c => c.type === "preserve" || keep.includes(c.quote)),
    rebuildPlan: reduced, rejectedDigest: digest,
  } };
}

function label(value: string) {
  return clean(value).replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]+/g, " ").trim().slice(0, 140);
}

// Never merge successes from different candidates. The visible report is descriptive
// only; the separate server-held plan is not permission to apply or regenerate.
export function partialEvidence(task: Task | undefined, prompt: string, plan: DebugPlan | undefined,
  results: CheckResult[], rejectedDigest?: string, independent?: unknown): PartialEvidence {
  const partial: PartialReport = { passed: [], failed: [], unverified: [], keep: [], exclude: [] };
  const observed = new Set<string>();
  for (const row of results) {
    const rule = plan?.checks.find(c => c.id === row.id);
    const title = label(rule?.title ?? row.title ?? row.expected);
    if (observed.has(row.id)) continue;
    observed.add(row.id);
    const valid = results.filter(r => r.id === row.id).length === 1 && !!row.actual.trim() && !!row.expected.trim();
    const status = valid && (row.status === "passed" || row.status === "failed") ? row.status : "unverified";
    if (rule?.assert === "noError" && status === "passed") continue;
    partial[status].push(title + (valid ? " · " + label(row.actual) : " · 观测缺失或重复"));
  }
  for (const c of plan?.checks ?? []) if (c.required && !observed.has(c.id))
    partial.unverified.push(label(c.title) + " · 未取得结果");
  if (!results.length && !plan) partial.unverified.push(...(task?.goals ?? []).map(label));
  const rebuild = independentGoals(task, prompt, plan, results, rejectedDigest, independent);
  if (!rebuild || !task) return { partial };
  partial.keep = [...rebuild.task.goals];
  partial.exclude = task.goals.filter(q => !partial.keep.includes(q));
  return { partial, rebuild };
}

export function debugProgress(job: DebugJob) {
  const attempt = job.attempts.find(a => !!job.bestRound && a.round === job.bestRound && !!a.digest && a.checks.length > 0) ?? job.attempts.findLast(a => a.digest && a.checks.length);
  if (!attempt) return;
  return partialEvidence(job.task, job.prompt, job.plan, attempt.checks).partial;
}

const evidence = new WeakMap<object, PartialEvidence>();
export function attachPartial<T>(error: T, progress?: PartialEvidence): T {
  if (progress && error instanceof Error) {
    evidence.set(error, progress);
    if (Object.isExtensible(error)) Object.defineProperty(error, "partial", {
      value: progress.partial, enumerable: false, configurable: true,
    });
  }
  return error;
}
export function partialOf(error: unknown): PartialReport | undefined {
  return error instanceof Error ? evidence.get(error)?.partial : undefined;
}
export function rebuildOf(error: unknown): Rebuild | undefined {
  return error instanceof Error ? evidence.get(error)?.rebuild : undefined;
}
