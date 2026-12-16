import { z } from "zod";

// P0-6 v1. Pure wire contracts. No store, model, route or tool imports.
export const protocol = "p06.v1" as const;
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
const seq = z.number().int().positive().safe();
const natural = z.number().int().nonnegative().safe();
const line = (length: number) => z.string().trim().min(1).max(length);
const actor = z.enum(["user", "assistant", "system"]);
const view = z.object({
  kind: z.enum(["draft", "candidate", "history", "published", "design"]),
  ref: id,
}).strict();
const selection = z.object({
  ref: id, version: id, viewport: z.enum(["desktop", "mobile"]),
}).strict();

// The server resolves scope, version, grants and content from opaque references.
export const submit = z.object({
  protocol: z.literal(protocol), requestId: id, conversationRef: id,
  text: line(4000), replyTo: id.optional(), relatedTask: id.optional(),
  view: view.optional(), selection: selection.optional(), attachments: z.array(id).max(4).optional(),
}).strict();
export const cancel = z.object({
  protocol: z.literal(protocol), requestId: id, expectedRevision: seq,
}).strict();
export const requestError = z.object({
  protocol: z.literal(protocol),
  code: z.enum(["invalid_request", "not_found", "stale", "key_conflict", "rate_limited", "unavailable"]),
  message: line(480),
}).strict();
export const receipt = z.object({
  protocol: z.literal(protocol), requestId: id, receivedAt: seq, lastSeq: seq,
  progressPath: z.string().regex(/^\/(?:[A-Za-z0-9_-]+\/)*api\/agent\/requests\/[A-Za-z0-9_-]+$/),
}).strict().refine(row => row.progressPath.endsWith("/" + row.requestId));
export const taskState = z.enum([
  "received", "understanding", "investigating", "executing", "verifying", "waiting",
  "delivered", "blocked", "cancelled", "failed", "superseded",
]);
export type TaskState = z.infer<typeof taskState>;
// State changes only. Repeated progress updates within a state are events.
const transitions: Record<TaskState, readonly TaskState[]> = {
  received: ["understanding"],
  understanding: ["investigating", "executing", "waiting", "delivered"],
  investigating: ["understanding"],
  executing: ["understanding", "verifying", "delivered"],
  verifying: ["understanding", "waiting", "delivered"],
  waiting: ["understanding", "executing"],
  blocked: ["understanding"],
  delivered: [], cancelled: [], failed: [], superseded: [],
};
export function allowsTransition(from: TaskState, to: TaskState): boolean {
  const targets = transitions[from];
  return targets.includes(to) || (targets.length > 0 && from !== to &&
    ["cancelled", "blocked", "failed", "superseded"].includes(to));
}
export const capability = z.enum([
  "conversation.recent", "design.current", "task.result", "version.summary", "build.location",
  "source.search", "source.read", "component.describe", "preview.inspect", "layout.measure",
  "vision.review", "web.edit", "data.revise", "build.check", "interaction.run", "candidate.review",
]);
const descriptor = z.object({ id: capability, purpose: line(160) }).strict();
const unique = (values: string[]) => new Set(values).size === values.length;
const createsCandidate = (name: string) => name === "web.edit" || name === "data.revise";
const references = z.array(id).max(32).refine(unique);
const goal = z.object({
  id, result: line(320), source: id, mode: z.enum(["read_only", "draft_candidate", "create"]),
}).strict();
export const firstTurn = z.object({
  message: z.object({ ref: id, text: line(4000) }).strict(),
  recent: z.array(z.object({ ref: id, role: actor, text: line(600) }).strict()).max(10),
  state: z.object({
    surface: z.enum(["home", "design", "workspace"]), view: view.optional(),
    lastTask: z.object({ ref: id, state: taskState, base: id.optional() }).strict().optional(),
    summary: line(480).optional(), selection: selection.optional(), attachments: z.array(id).max(4).optional(),
  }).strict(),
  capabilities: z.array(descriptor).refine(rows => unique(rows.map(c => c.id))),
  skills: z.array(z.object({ id, purpose: line(160) }).strict()).max(24).optional(),
}).strict().refine(t => unique([t.message.ref, ...t.recent.map(m => m.ref)]) &&
  unique((t.skills ?? []).map(s => s.id)));

const lookup = z.object({
  action: z.literal("inspect"), capability, ref: id, purpose: line(240),
}).strict();
const next = z.discriminatedUnion("action", [
  z.object({ action: z.literal("answer"), text: line(4000), evidence: references }).strict(),
  z.object({ action: z.literal("clarify"), question: line(320), options: z.array(line(160)).max(4) }).strict(),
  lookup,
  z.object({ action: z.literal("skill"), skillId: id, purpose: line(240) }).strict(),
  z.object({ action: z.literal("prepare"), capability: z.enum(["web.edit", "data.revise"]),
    target: id, goals: z.array(id).min(1).max(12).refine(unique) }).strict(),
]);
export const decision = z.object({
  intent: z.enum(["create", "discuss", "revise_plan", "question", "investigate", "change", "repair",
    "clarify", "versions", "capability", "protect", "withdraw"]),
  relation: z.object({
    kind: z.enum(["new", "follow_up", "supplement", "correct", "replace", "withdraw"]), ref: id.optional(),
  }).strict().refine(r => r.kind === "new" ? !r.ref : !!r.ref),
  summary: line(320), goals: z.array(goal).min(1).max(12),
  preserve: z.array(z.object({ id, result: line(320), source: id }).strict()).max(12),
  uncertainties: z.array(line(240)).max(12), next,
}).strict().refine(d => {
  if (!unique([...d.goals, ...d.preserve].map(g => g.id))) return false;
  const action = d.next;
  if (action.action === "inspect") return !createsCandidate(action.capability);
  if (action.action !== "prepare") return true;
  const mode = d.intent === "create" ? "create" : "draft_candidate";
  return ["create", "change", "repair"].includes(d.intent) &&
    action.goals.every(key => d.goals.some(g => g.id === key && g.mode === mode));
}, "目标重复、引用无效或动作超出本轮范围");

// Internal registration only. Model output never supplies effects or implementation paths.
export const skill = z.object({
  protocol: z.literal(protocol), id, version: seq, purpose: line(160),
  capabilities: z.array(capability).refine(unique), independentReview: z.boolean(),
}).strict();
export const tool = descriptor.extend({
  protocol: z.literal(protocol), version: seq, inputSchema: id, resultSchema: id,
  effect: z.enum(["read", "isolated", "candidate"]),
  resource: z.enum(["local", "browser", "model", "development"]),
  timeoutMs: seq, cancellable: z.boolean(), reusable: z.boolean(),
}).strict().refine(t => createsCandidate(t.id) === (t.effect === "candidate") &&
  (!t.reusable || t.effect === "read"));
export const taskRevision = z.object({
  taskId: id, revision: seq, lastMessageSeq: seq, state: taskState,
  baseVersionId: id.optional(), proposalId: id.optional(), ruleRevision: natural.optional(),
  artifactHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
}).strict().refine(t => !t.proposalId || !!t.baseVersionId);
export const decisionRecord = z.object({
  requestId: id, decisionId: id, modelCallId: id, taskId: id, revision: seq,
  decision,
}).strict();
export const toolCall = z.object({
  callId: id, requestId: id, decisionId: id, taskId: id, revision: seq,
  capability, ref: id, purpose: line(240), argsRef: id.optional(), deadlineAt: seq,
}).strict();
const fact = z.object({
  id, source: z.enum(["build", "version", "browser", "source", "history", "review"]),
  status: z.enum(["passed", "failed", "unverified", "unchanged", "observed"]), summary: line(320),
}).strict();
const reply = z.object({
  capability, ref: id, scope: z.object({
    base: id, attempt: seq.optional(), artifactHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  }).strict(),
}).strict();
export const toolResult = z.discriminatedUnion("outcome", [
  reply.extend({ outcome: z.literal("ok"), facts: z.array(fact).max(32).refine(rows => unique(rows.map(f => f.id))),
    more: z.array(capability).refine(unique) }),
  reply.extend({ outcome: z.literal("unavailable"), code: z.enum([
    "stale", "denied", "missing", "unsupported", "exhausted", "duplicate", "timeout", "failed",
  ]), retryable: z.boolean() }),
]);

export const observation = z.object({
  goalId: id, checkId: id, methodVersion: seq,
  status: z.enum(["passed", "failed", "unverified", "blocked"]),
  evidence: references, artifactHash: z.string().regex(/^[a-f0-9]{64}$/),
}).strict().refine(o => o.evidence.length > 0 || !["passed", "failed"].includes(o.status));

export const delivery = z.object({
  taskId: id, revision: seq, proposalId: id.optional(),
  artifactHash: z.string().regex(/^[a-f0-9]{64}$/),
  required: z.array(z.object({ checkId: id, goalId: id, methodVersion: seq }).strict()).min(1)
    .refine(rows => unique(rows.map(c => c.checkId))),
  checks: z.array(observation),
  status: z.enum(["verified", "trial", "blocked"]),
}).strict().refine(d => {
  const ids = d.checks.map(c => c.checkId);
  if (!unique(ids) || d.checks.some(c => c.artifactHash !== d.artifactHash)) return false;
  if (d.status === "blocked") return !d.proposalId;
  if (!d.required.every(key => d.checks.some(c => c.checkId === key.checkId &&
      c.goalId === key.goalId && c.methodVersion === key.methodVersion))) return false;
  if (d.checks.some(c => c.status === "failed" || c.status === "blocked")) return false;
  return d.status === "verified" ? d.checks.every(c => c.status === "passed") :
    d.checks.some(c => c.status === "unverified");
}, "缺少必检结果、产物不一致或交付状态与证据冲突");

export const endEvents = ["waiting_for_user", "completed", "blocked", "cancelled", "failed"] as const;
export const eventKind = z.enum([
  "received", "understood", "evidence_ready", "candidate_ready", "verification_updated", ...endEvents,
]);
export const errorCode = z.enum(["invalid_request", "not_found", "stale", "key_conflict", "busy",
  "rate_limited", "model_unavailable", "invalid_decision", "tool_unavailable", "verification_failed",
  "timeout", "interrupted", "internal"]);
export const event = z.object({
  protocol: z.literal(protocol), requestId: id, seq, at: seq, kind: eventKind,
  taskId: id, revision: seq, summary: line(480), resultRef: id.optional(),
  code: errorCode.optional(),
}).strict().refine(e => (e.seq === 1) === (e.kind === "received") &&
  (["blocked", "failed"].includes(e.kind) === !!e.code));
const terminalStates: Record<typeof endEvents[number], TaskState[]> = {
  waiting_for_user: ["waiting"], completed: ["delivered"], blocked: ["blocked"],
  cancelled: ["cancelled", "superseded"], failed: ["failed"],
};
// A reconnect must recover the actual reply, even if all SSE events have expired.
export const snapshot = z.object({
  usage: z.object({
    requests: natural, inputTokens: natural.nullable(), outputTokens: natural.nullable(),
    missingInput: natural, missingOutput: natural,
    stages: z.array(z.object({ stage: z.string().regex(/^[A-Z_]{1,64}$/), requests: natural }).strict()).max(32),
  }).strict().optional(),
  protocol: z.literal(protocol), requestId: id, task: taskRevision, lastSeq: seq,
  terminal: z.enum(endEvents).nullable(), summary: line(480), code: errorCode.optional(),
  result: z.object({
    text: line(4000), evidence: references, options: z.array(line(160)).max(4).optional(),
  }).strict().optional(),
  resultRef: id.optional(),
  actions: z.array(z.enum(["cancel", "retry", "reply", "preview", "review"])).refine(unique),
}).strict().refine(s => {
  if ((s.terminal === "failed" || s.terminal === "blocked") !== !!s.code) return false;
  if (s.terminal === null)
    return !Object.values(terminalStates).some(states => states.includes(s.task.state));
  if (s.lastSeq === 1 || s.actions.includes("cancel") || !terminalStates[s.terminal].includes(s.task.state))
    return false;
  return !!s.result || (s.terminal !== "completed" && s.terminal !== "waiting_for_user");
}, "快照与请求结束状态不一致或缺少答复");

// Validate a complete, deduplicated log for one request. A live prefix is allowed.
export const eventLog = z.array(event).min(1).refine(rows => rows.every((e, i) =>
  e.seq === i + 1 && e.requestId === rows[0].requestId && e.taskId === rows[0].taskId &&
  (!i || e.revision >= rows[i - 1].revision) &&
  (i === rows.length - 1 || !endEvents.some(k => k === e.kind))));

// No free-form fields, payloads or user identifiers in the performance stream.
export const metric = z.object({
  requestId: id, spanId: id, stage: z.enum(["decision", "model", "tool", "browser", "build", "resource_wait",
    "user_wait", "receipt", "first_feedback", "preview", "total"]),
  outcome: z.enum(["ok", "failed", "blocked", "cancelled", "unknown"]),
  durationMs: natural.nullable(), inputTokens: natural.nullable(), outputTokens: natural.nullable(),
}).strict();

export type AgentRequest = z.infer<typeof submit>;
export type CancelRequest = z.infer<typeof cancel>;
export type RequestError = z.infer<typeof requestError>;
export type Receipt = z.infer<typeof receipt>;
export type DecisionInput = z.infer<typeof firstTurn>;
export type Decision = z.infer<typeof decision>;
export type DecisionRecord = z.infer<typeof decisionRecord>;
export type TaskRevision = z.infer<typeof taskRevision>;
export type Skill = z.infer<typeof skill>;
export type Tool = z.infer<typeof tool>;
export type ToolCall = z.infer<typeof toolCall>;
export type ToolResult = z.infer<typeof toolResult>;
export type Observation = z.infer<typeof observation>;
export type Delivery = z.infer<typeof delivery>;
export type AgentEvent = z.infer<typeof event>;
export type Snapshot = z.infer<typeof snapshot>;
export type Metric = z.infer<typeof metric>;

// First-turn provenance only. Authorization, revision and evidence checks still belong to the host.
export function referencesInScope(input: DecisionInput, output: Decision): boolean {
  const { state } = input;
  const sources = [input.message.ref, ...input.recent.filter(m => m.role === "user").map(m => m.ref)];
  const refs = [...sources, ...input.recent.map(m => m.ref), state.view?.ref, state.lastTask?.ref,
    state.selection?.ref, ...(state.attachments ?? [])];
  if (output.relation.ref && !refs.includes(output.relation.ref)) return false;
  if (![...output.goals, ...output.preserve].every(g => sources.includes(g.source))) return false;
  const action = output.next;
  switch (action.action) {
    case "inspect":
      return refs.includes(action.ref) && input.capabilities.some(c => c.id === action.capability);
    case "prepare":
      return refs.includes(action.target) && input.capabilities.some(c => c.id === action.capability);
    case "skill":
      return !!input.skills?.some(s => s.id === action.skillId);
    case "answer":
      return action.evidence.every(ref => refs.includes(ref));
    case "clarify":
      return true;
  }
}
