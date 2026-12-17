/** 不含脚本、选择器、网络地址或运行权限。after 是已执行的动作数，从 1 开始。 */
export type Action = {
  action: "click" | "fill" | "press" | "tap" | "observe" | "wait" | "reload";
  target?: string;
  value?: string;
  ms?: number;
  as?: string;
};

export type Check = {
  id: string;
  title: string;
  assert: "changed" | "stable" | "progress" | "equals" | "contains" | "visible" | "hidden" |
    "count" | "grid" | "layout" | "motion" | "direction" | "restarted" | "persisted" | "absent" | "noError";
  target: string;
  from?: string;
  expected?: string;
  required: boolean;
  role: "goal" | "regression";
  after: number;
};

export type DebugPlan = {
  goal: string;
  steps: Action[];
  checks: Check[];
  viewport: "desktop" | "mobile";
  digest: string;
};

export type Observation = {
  id: string;
  status: "passed" | "failed" | "needs_review" | "skipped";
  expected: string;
  actual: string;
  detail: string;
};

export type DebugEvidence = {
  id: string;
  source: "feedback" | "preview" | "service" | "source" | "browser" | "verification";
  summary: string;
  code?: string;
  location?: { file: string; line: number; column?: number };
  step?: number;
  ts?: number;
};

export type DebugFinding = {
  status: "confirmed" | "suspected" | "insufficient";
  summary: string;
  evidenceIds: string[];
};

export type DebugDiagnosis = {
  editScope?: "style" | "component";
  scope?: "project" | "external" | "uncertain";
  reproduction: "reproduced" | "not_reproduced" | "unverified";
  evidence: DebugEvidence[];
  findings: DebugFinding[];
  next?: string;
};

export type DebugAttempt = {
  round: number;
  cause: string;
  change: string;
  result: string;
  checks: Observation[];
  digest?: string;
  evidence?: DebugEvidence[];
  // 仅服务端调试记忆读取。HTTP 层移除源码差异。
  diff?: string[];
};

export type DebugJob = {
  usage?: import("../usage-types").TurnUsage;
  id: string;
  partial?: import("../agents/partial").PartialReport;
  bestRound?: number;
  task?: {
    rebuildPlan?: DebugPlan;
    rejectedDigest?: string;
    presentation?: boolean; goals: string[]; preserve: string[];
    outcomes?: { result: string; interact: boolean }[];
    grounded?: boolean; criteria?: { quote:string; type:"goal"|"preserve" }[];
    layout?: { live?: { path: string; needsEntry: boolean }; viewport: "desktop" | "mobile"; selected?: string; target?: string; size?: string;
      fit?: boolean; preserveSize?: boolean; baseline?: string; allowOverflowX?: boolean };
  };
  issueId: string;
  modelCalls?: number;
  manualReview?: string;
  baseVersionId: string;
  status: "queued" | "planning" | "reproducing" | "repairing" | "checking" | "pending_confirmation" |
    "not_reproduced" | "needs_review" | "failed" | "cancelled" | "superseded" | "applied" | "timed_out";
  prompt: string;
  message: string;
  plan?: DebugPlan;
  baseline?: Observation[];
  diagnosis?: DebugDiagnosis;
  attempts: DebugAttempt[];
  proposalId?: string;
  versionId?: string;
  startedAt: number;
  finishedAt?: number;
}
