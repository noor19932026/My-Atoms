import { z } from "zod";
import type {
  Capability, CheckInput, CheckResult, CheckStage, Context, ExtensionEvent, HostCall,
  Observation, Operation, ToolCommand, ToolResult,
} from "./contracts";
import type { Registry } from "./registry";

// 输入按能力提取，嵌套对象也使用白名单。模块回包使用严格结构，不能携带宿主控制字段。
const id = z.string().min(1).max(128);
const code = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/);
const message = z.string().trim().min(1).max(500);
const identity = z.object({
  requestId: id, projectId: id, baseVersionId: id.optional(), proposalId: id.optional(),
  runId: id.optional(), targetVersionId: id.optional(), deploymentId: id.optional(),
});
const fieldType = z.enum(["text", "textarea", "number", "date", "select", "boolean"]);
const rules = z.array(z.object({
  id, collection: id, field: id.optional(), fieldType: fieldType.optional(),
  kind: z.enum(["exists", "required", "type"]), label: message,
}).refine(r => r.kind === "exists" || (r.field && (r.kind !== "type" || r.fieldType))));
const spec = z.object({
  appName: message, tagline: z.string(), accent: id,
  collections: z.array(z.object({
    name: id, label: message,
    fields: z.array(z.object({
      name: id, label: message, type: fieldType,
      required: z.boolean().optional(), options: z.array(z.string()).optional(),
    })),
  })),
  pages: z.array(z.object({
    id, title: message, kind: z.enum(["dashboard", "list", "form"]),
    collection: id.optional(), icon: z.string(),
  })),
});
const snapshot = z.object({ projectId: id, id, spec, files: z.record(z.string()) });
const changes = z.array(z.object({
  collection: id.optional(), field: id.optional(), attribute: id,
  before: z.string().optional(), after: z.string().optional(),
}));
const observation = z.object({ code, evidence: message, action: message }).strict();
const checksum = z.string().regex(/^[a-f0-9]{64}$/);
const checkIds = z.array(id).min(1).max(6).refine(values => new Set(values).size === values.length);
const verification = z.object({
  baseVersionId: id, planDigest: checksum, candidateDigest: checksum, checkedDigest: checksum,
  required: checkIds, goals: checkIds, failedBefore: checkIds, passedAfter: checkIds,
});
const eventSchema = z.object({
  eventId: id, projectId: id, occurredAt: z.number().int().nonnegative(),
  type: z.enum(["afterCommit", "afterPublish", "onRuntimeError", "onRunFailure", "onPlanningFallback"]),
  runId: id.optional(), deploymentId: id.optional(),
  payload: z.object({ code, status: z.number().int().optional(), versionId: id.optional() }),
});
const checkResult = z.object({
  decision: z.enum(["pass", "block"]), code, message,
  targets: z.array(z.object({ collection: id, field: id.optional() }).strict()).optional(),
  evidence: z.unknown().optional(), hints: z.array(message).optional(),
}).strict();
const comparison = z.object({
  unchanged: z.array(z.string()),
  changes: z.array(z.object({
    area: message, label: message, before: z.string().optional(), after: z.string().optional(),
    risk: z.object({
      collection: id, field: id.optional(), check: z.enum(["missing", "filled", "all", "options"]),
      options: z.array(z.string()).optional(),
    }).strict().optional(),
  }).strict()),
  files: z.array(z.object({
    path: message, kind: z.enum(["新增", "移除", "修改"]), added: z.number().int().nonnegative(),
    removed: z.number().int().nonnegative(), lines: z.array(z.string().max(300)).max(80),
  }).strict()),
}).strict();
const toolError = z.object({ code, message }).strict();
const guidance = z.object({ kind: z.literal("guidance"), data: z.object({ text: message }).strict() }).strict();
const compared = z.object({ kind: z.literal("comparison"), data: comparison }).strict();

// 证据也必须可序列化。冻结 Map、Date 等对象无法禁止修改其内部状态。
function freeze<T>(value: T, depth = 0): T {
  if (depth > 24 || typeof value === "bigint" || (typeof value === "number" && !Number.isFinite(value))) {
    throw new Error("扩展数据格式无效");
  }
  if (value && typeof value === "object") {
    if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype) {
      throw new Error("扩展数据必须是普通对象");
    }
    for (const child of Object.values(value)) freeze(child, depth + 1);
    Object.freeze(value);
  }
  return value;
}

function selectInput(keys: readonly Capability[], input: CheckInput & ToolCommand, projectId: string) {
  const selected: CheckInput & ToolCommand = {
    ...(keys.includes("candidate") && { candidate: spec.parse(input.candidate) }),
    ...(keys.includes("rules") && { rules: rules.parse(input.rules) }),
    ...(keys.includes("changes") && { changes: changes.parse(input.changes) }),
    ...(keys.includes("verification") && { verification: verification.parse(input.verification) }),
    ...(keys.includes("diagnostic") && { diagnostic: observation.extend({
      id, stage: z.enum(["构建", "预览", "规划"]).optional(),
    }).strip().parse(input.diagnostic) }),
    ...(keys.includes("snapshots") && { snapshots: z.object({ from: snapshot, to: snapshot }).parse(input.snapshots) }),
  };
  const pair = selected.snapshots;
  if (pair && (pair.from.projectId !== projectId || pair.to.projectId !== projectId)) {
    throw new Error("跨项目快照");
  }
  return freeze(selected);
}

type Failure = "missing" | "disabled" | "invalid_input" | "invalid_result" | "exception" |
  "timeout" | "cancelled" | "transaction";
type Outcome<T> = { ok: true; result: T } | { ok: false; code: Failure };
type Entry = { id: string; elapsedMs: number };
type CheckEntry = Entry & { stage: CheckStage } & Outcome<CheckResult>;
export type CheckReport = { steps: CheckEntry[] } & ({ ok: true } | { ok: false; code: Failure | "blocked" });
export type ObservationEntry = Entry & { eventId: string } & Outcome<Observation | undefined>;
export type ToolReport =
  | { ok: true; result: Extract<ToolResult, { kind: string }> }
  | { ok: false; code: string; message?: string };
type Call = { ids: ReturnType<typeof identity.parse>; signal?: AbortSignal; deadline: number };

function prepare(call: HostCall): Call {
  const deadline = call.deadlineAt ?? Date.now() + 120_000;
  if (!Number.isFinite(deadline)) throw new Error("无效截止时间");
  return { ids: identity.parse(call), signal: call.signal, deadline };
}

/** 只执行受信任的内置模块。超时后撤销子信号并丢弃迟到结果，不能抢占同步代码。 */
export function createRunner(registry: Registry, inWriteTransaction: () => boolean) {
  async function invoke<T>(
    call: Call, operation: string, timeoutMs: number, work: (ctx: Context) => unknown,
    validate: (output: unknown) => T,
  ): Promise<Outcome<T>> {
    const until = Math.min(call.deadline, Date.now() + timeoutMs);
    const stopped = (): Failure | undefined => call.signal?.aborted ? "cancelled" :
      Date.now() >= until ? "timeout" : inWriteTransaction() ? "transaction" : undefined;
    const early = stopped();
    if (early) return { ok: false, code: early };

    const child = new AbortController();
    let stop!: (value: Outcome<T>) => void;
    const interrupted = new Promise<Outcome<T>>(resolve => { stop = resolve; });
    const cancel = (reason: Failure) => {
      stop({ ok: false, code: reason });
      child.abort();
    };
    const onAbort = () => cancel("cancelled");
    const remainingMs = Math.max(1, until - Date.now());
    const timer = setTimeout(() => cancel("timeout"), remainingMs);
    call.signal?.addEventListener("abort", onAbort, { once: true });
    const context = Object.freeze({ ...call.ids, operation, remainingMs, signal: child.signal });

    async function execute(): Promise<Outcome<T>> {
      let output: unknown;
      try {
        output = await work(context);
      } catch {
        return { ok: false, code: "exception" };
      }
      if (child.signal.aborted) return { ok: false, code: "cancelled" };
      const reason = stopped();
      if (reason) return { ok: false, code: reason };
      try {
        return { ok: true, result: validate(output) };
      } catch {
        return { ok: false, code: "invalid_result" };
      }
    }

    try {
      const outcome = await Promise.race([interrupted, execute()]);
      const reason = stopped();
      return reason ? { ok: false, code: reason } : outcome;
    } finally {
      clearTimeout(timer);
      call.signal?.removeEventListener("abort", onAbort);
      child.abort();
    }
  }

  async function runChecks(
    stage: CheckStage, operation: Operation, host: HostCall, input: CheckInput,
  ): Promise<CheckReport> {
    const steps: CheckEntry[] = [];
    try {
      const call = prepare(host);
      const plan = registry.plan(operation, stage);
      if (plan.missing.length) {
        for (const id of plan.missing) steps.push({ id, stage, elapsedMs: 0, ok: false, code: "missing" });
        return { ok: false, code: "missing", steps };
      }
      // 在首次 await 之前拍下所有投影，避免串行检查期间读到宿主已变更的对象。
      const jobs = plan.steps.map(step => ({
        ...step, view: selectInput(step.extension.capabilities, input, call.ids.projectId),
      }));
      for (const { extension, view, timeoutMs, validatePass } of jobs) {
        const started = Date.now();
        const outcome = await invoke(call, operation, timeoutMs,
          ctx => extension.check(Object.freeze({ ...ctx, stage }), view),
          output => {
            const result = freeze(checkResult.parse(structuredClone(output)));
            if (result.decision === "pass" && validatePass(result, view) !== true) {
              throw new Error("缺少有效的检查证据");
            }
            return result;
          });
        steps.push({ id: extension.id, stage, elapsedMs: Date.now() - started, ...outcome });
        if (!outcome.ok) return { ok: false, code: outcome.code, steps };
        if (outcome.result.decision === "block") return { ok: false, code: "blocked", steps };
      }
      if (call.signal?.aborted) return { ok: false, code: "cancelled", steps };
      if (Date.now() >= call.deadline) return { ok: false, code: "timeout", steps };
      return { ok: true, steps };
    } catch {
      return { ok: false, code: "invalid_input", steps };
    }
  }

  async function executeTool(command: string, host: HostCall, input: ToolCommand): Promise<ToolReport> {
    const binding = registry.tool(command);
    if (!binding) return { ok: false, code: "disabled" };
    try {
      const call = prepare(host);
      const { extension, timeoutMs } = binding;
      const view = selectInput(extension.capabilities, input, call.ids.projectId);
      const outcome = await invoke<ToolResult>(call, command, timeoutMs, ctx => extension.execute(ctx, view), value => {
        const schema = extension.resultKind === "comparison" ? compared : guidance;
        return freeze(z.union([toolError, schema]).parse(value));
      });
      if (!outcome.ok) return outcome;
      if ("code" in outcome.result) return { ok: false, ...outcome.result };
      return { ok: true, result: outcome.result };
    } catch {
      return { ok: false, code: "invalid_input" };
    }
  }

  // 订阅表固定，因此按整次投递去重。只覆盖本实例在途与最近 1024 个事件。
  // 跨重启由宿主按事件和处理器标识保证落库幂等，SSE 历史回放无需调用 notify。
  const pending = new Set<string>();
  const recent = new Set<string>();
  async function notify(host: HostCall, input: ExtensionEvent): Promise<ObservationEntry[]> {
    const call = prepare(host);
    const event = freeze(eventSchema.parse(input));
    if (event.projectId !== call.ids.projectId ||
        (event.type === "afterPublish" && !event.deploymentId) ||
        (["afterCommit", "onRunFailure"].includes(event.type) && !event.runId) ||
        (call.ids.runId && event.runId && call.ids.runId !== event.runId) ||
        (call.ids.deploymentId && event.deploymentId && call.ids.deploymentId !== event.deploymentId)) {
      throw new Error("事件与上下文不匹配");
    }
    const key = JSON.stringify([event.projectId, event.eventId]);
    if (pending.has(key) || recent.has(key)) return [];
    if (inWriteTransaction()) throw new Error("写事务内不能通知扩展");
    pending.add(key);
    const results: ObservationEntry[] = [];
    try {
      for (const { extension, timeoutMs } of registry.observers(event.type)) {
        const started = Date.now();
        const outcome = await invoke(call, event.type, timeoutMs, ctx => extension.handle(ctx, event),
          value => value === undefined ? undefined : freeze(observation.parse(value)));
        results.push({ id: extension.id, eventId: event.eventId, elapsedMs: Date.now() - started, ...outcome });
      }
      return results;
    } finally {
      pending.delete(key);
      recent.add(key);
      if (recent.size > 1024) recent.delete(recent.values().next().value!);
    }
  }

  return Object.freeze({ runChecks, executeTool, notify });
}
