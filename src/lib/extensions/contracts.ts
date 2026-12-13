/** v1 只装配受信任的内置实现。授权、候选保管和最终写入都属于宿主。 */
import type { Spec } from "../types";
import type { Comparison } from "../review";
import type { Rule } from "../protection-types";

export type CheckStage = "afterPlan" | "beforeBuild" | "afterBuild" | "beforeCommit" | "beforeRestore" | "beforePublish";
export type EventType = "afterCommit" | "afterPublish" | "onRuntimeError" | "onRunFailure" | "onPlanningFallback";
export type Operation = "create" | "iterate" | "restore" | "publish";
export type Capability = "changes" | "candidate" | "rules" | "snapshots" | "diagnostic" | "event" | "verification";
export type ReadonlyData<T> = T extends object ? { readonly [K in keyof T]: ReadonlyData<T[K]> } : T;
type Result<T> = T | Promise<T>;

// 只传入服务端已核定的标识。deadlineAt 是整次调用的绝对截止时间（毫秒）。
export interface HostCall {
  requestId: string;
  projectId: string;
  baseVersionId?: string;
  proposalId?: string;
  runId?: string;
  targetVersionId?: string;
  deploymentId?: string;
  deadlineAt?: number;
  signal?: AbortSignal;
}

export type Context = Readonly<Omit<HostCall, "deadlineAt" | "signal"> & {
  operation: string;
  remainingMs: number;
  signal: AbortSignal;
}>;

export type CheckInput = ReadonlyData<{
  verification?: {
    baseVersionId: string;
    planDigest: string;
    candidateDigest: string;
    checkedDigest: string;
    required: string[];
    goals: string[];
    failedBefore: string[];
    passedAfter: string[];
  };
  changes?: { collection?: string; field?: string; attribute: string; before?: string; after?: string }[];
  candidate?: Spec;
  rules?: Rule[];
}>;

export interface CheckResult {
  decision: "pass" | "block";
  code: string;
  message: string;
  targets?: readonly { collection: string; field?: string }[];
  evidence?: unknown;
  hints?: readonly string[];
}

export type Snapshot = { projectId: string; id: string; spec: Spec; files: Record<string, string> };
export type ToolCommand = ReadonlyData<{
  snapshots?: { from: Snapshot; to: Snapshot };
  diagnostic?: { id: string; code: string; evidence: string; action: string; stage?: "构建" | "预览" | "规划" };
}>;
export type ToolResult =
  | { kind: "comparison"; data: Comparison }
  | { kind: "guidance"; data: { text: string } }
  | { code: string; message: string };

export type ExtensionEvent = ReadonlyData<{
  eventId: string;
  type: EventType;
  projectId: string;
  occurredAt: number;
  runId?: string;
  deploymentId?: string;
  payload: { code: string; status?: number; versionId?: string };
}>;
export type Observation = { code: string; evidence: string; action: string };

interface Manifest {
  id: string;
  apiVersion: 1;
  capabilities: readonly Capability[];
}

export interface Check extends Manifest {
  kind: "check";
  stages: readonly CheckStage[];
  check(context: Context & { readonly stage: CheckStage }, input: CheckInput): Result<CheckResult>;
}

export interface Tool extends Manifest {
  kind: "tool";
  command: string;
  resultKind: "comparison" | "guidance";
  execute(context: Context, command: ToolCommand): Result<ToolResult>;
}

export interface Observer extends Manifest {
  kind: "observer";
  events: readonly EventType[];
  handle(context: Context, event: ExtensionEvent): Result<Observation | void>;
}

// 宿主独立声明授权和结果约束。检查器本身不能决定何种证据可放行。
export interface Binding {
  extension: Check | Tool | Observer;
  grants: readonly Capability[];
  enabled?: boolean;
  order?: number;
  timeoutMs?: number;
  operations?: readonly Operation[];
  validatePass?: (result: ReadonlyData<CheckResult>, input: CheckInput) => boolean;
}

export interface Requirement {
  operation: Operation;
  stage: CheckStage;
  ids: readonly string[];
}
