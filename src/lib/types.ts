// ─────────────────────────────────────────────────────────────
// 领域模型：一次「生成」的完整状态都在这里
// ─────────────────────────────────────────────────────────────

import type { WebContent } from "./web/types";
import type { DesignQuestion } from "./design/types";

export type FieldType = "text" | "textarea" | "number" | "date" | "select" | "boolean";

export interface Field {
  name: string;
  label: string;
  type: FieldType;
  required?: boolean;
  options?: string[];
}

export interface Collection {
  name: string; // 数据集合标识，snake_case
  label: string; // 中文展示名
  fields: Field[];
}

export type PageKind = "dashboard" | "list" | "form";

export interface Page {
  id: string;
  title: string;
  kind: PageKind;
  collection?: string;
  icon: string;
}

export interface Spec {
  web?: WebContent;
  appName: string;
  tagline: string;
  accent: string;
  collections: Collection[];
  pages: Page[];
}

export type ProjectStatus = "draft" | "building" | "preview_ready" | "published";

export interface Project {
  id: string;
  slug: string;
  name: string;
  prompt: string;
  status: ProjectStatus;
  spec: Spec | null;
  createdAt: number;
  updatedAt: number;
  draftVersionId?: string;
  deploymentId?: string;
  publishedVersionId?: string;
  deployUrl?: string;
}

export type RunStatus =
  | "queued"
  | "planning"
  | "scaffolding"
  | "implementing"
  | "verifying"
  | "repairing"
  | "ready"
  | "deployed"
  | "failed"
  | "cancelled";

export interface Run {
  usage?: import("./usage-types").TurnUsage;
  id: string;
  projectId: string;
  prompt: string;
  mode: "create" | "iterate" | "restore";
  status: RunStatus;
  phase: string;
  baseVersionId?: string;
  parentRunId?: string;
  model: string;
  costUsd: number;
  credits: number;
  repairRound: number;
  error?: string;
  cancelRequested: boolean;
  startedAt: number;
  finishedAt?: number;
  /** 已确认方案的处理时间，不含等待用户确认的时间。 */
  preparationMs?: number;
  heartbeatAt: number;
  unchanged?: boolean;
  source?: "llm" | "rules" | "snapshot";
  summary?: string;
  proposalId?: string;
  ruleRevision?: number;
  diagnostic?: Diagnostic;
}

export type DiagnosticCode = "compile" | "generation" | "snapshot" | "impact" | "timeout" |
  "invalid" | "missing" | "expired" | "revision" | "limit" | "network" | "runtime" | "fallback";

export interface Diagnostic {
  id: string;
  ts: number;
  versionId?: string;
  code: DiagnosticCode;
  stage: "构建" | "预览" | "规划";
  evidence: string;
  action: string;
  title: string;
}

export interface Exchange {
  usage?: import("./usage-types").TurnUsage;
  id: string;
  /** 未核实的答复仍可展示，但不可作为后续会话的依据。 */
  memoryEligible?: boolean;
  ts: number;
  durationMs?: number;
  prompt: string;
  text: string;
  kind: "answer" | "clarify" | "unsupported" | "unchanged";
  choices?: string[];
  questions?: DesignQuestion[];
  model?: string;
  replyTo?: string;
  basedOnProposal?: string | null;
  basedOnRun?: string | null;
  baseVersionId?: string;
}

export interface ChatLine {
  progressRef?: string;
  journal?: { id: string; state: "failed" | "done" | "waiting"; debugId?: string };
  usage?: import("./usage-types").TurnUsage;
  exchangeKind?: Exchange["kind"];
  role: "me" | "ai";
  text: string;
  finishedAt?: number;
  durationMs?: number;
  runId?: string;
  versionId?: string;
  choices?: string[];
  questions?: DesignQuestion[];
  exchangeId?: string;
  source?: string;
}

export type RunEventType =
  | "run.status"
  | "agent.thinking"
  | "assistant.reply"
  | "spec.ready"
  | "file.updated"
  | "build.started"
  | "build.failed"
  | "build.passed"
  | "repair.started"
  | "preview.ready"
  | "cost.updated"
  | "run.done";

export interface RunEvent {
  seq: number;
  ts: number;
  type: RunEventType;
  data: Record<string, unknown>;
}

export interface Version {
  id: string;
  projectId: string;
  runId: string;
  label: string;
  parentVersionId?: string;
  restoredFrom?: string;
  artifactHash: string;
  spec: Spec;
  files: Record<string, string>;
  createdAt: number;
}

export const RESOURCE_CATEGORIES = ["办公", "电商", "生活", "内容", "教育", "工具", "其他"] as const;

export interface ShareMetadata {
  title: string;
  description: string;
  category: typeof RESOURCE_CATEGORIES[number];
  author: string;
  allowRemix: boolean;
}

export interface Resource extends ShareMetadata {
  id: string;
  updatedAt: number;
  accent: string;
  version: number;
  remixCount: number;
  revision: string;
}

export type ShareCommand =
  | ({ action: "share"; expectedDeploymentId: string; expectedRevision: string | null } & ShareMetadata)
  | { action: "unshare"; expectedRevision: string };
