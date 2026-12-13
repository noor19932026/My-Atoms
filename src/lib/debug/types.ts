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
    "count" | "motion" | "direction" | "persisted" | "absent" | "noError";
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

export type DebugAttempt = {
  round: number;
  cause: string;
  change: string;
  result: string;
  checks: Observation[];
  digest?: string;
};

export type DebugJob = {
  id: string;
  issueId: string;
  baseVersionId: string;
  status: "queued" | "planning" | "reproducing" | "repairing" | "checking" | "pending_confirmation" |
    "not_reproduced" | "needs_review" | "failed" | "cancelled" | "superseded" | "applied" | "timed_out";
  prompt: string;
  message: string;
  plan?: DebugPlan;
  baseline?: Observation[];
  attempts: DebugAttempt[];
  proposalId?: string;
  versionId?: string;
  startedAt: number;
  finishedAt?: number;
}
