import type { Proposal } from "@/lib/review";
import type { Run } from "@/lib/types";

export type RepairState = { verified: boolean; label: string; detail: string };

type Repair = NonNullable<Proposal["repair"]> & {
  replay?: { status: "passed" | "needs_review"; detail: string };
};

export function candidateState(repair: Repair): RepairState {
  const replay = repair.replay;
  const evidence = typeof replay?.detail === "string" ? replay.detail.trim() : "";
  const verified = replay?.status === "passed" && !!evidence;
  return {
    verified,
    label: verified ? "候选已验证" : "候选待复测",
    detail: evidence || "缺少原异常的复测记录，请在应用后按步骤复测。",
  };
}

const verifiedLabel = "修复已应用 · 已验证";
const pendingLabel = "修复已应用 · 待复测";

// Only the server-generated first line of a completed repair run carries a verdict.
// Older summaries and the model's free-form verification steps are not evidence.
export function appliedState(run: Pick<Run, "mode" | "status" | "summary">, text: string): RepairState | null {
  if (run.mode !== "iterate" || (run.status !== "ready" && run.status !== "deployed")) return null;
  const [header, ...body] = (run.summary || text).split(/\r?\n/);
  const legacy = header.startsWith("修复方案已应用到新草稿");
  const verified = !!run.summary && header === verifiedLabel;
  if (!legacy && header !== pendingLabel && header !== verifiedLabel) return null;
  const steps = body.join("\n").trim();
  return {
    verified,
    label: verified ? verifiedLabel : pendingLabel,
    detail: legacy
      ? "此版本仅记录了编译通过，请在预览中复测原操作。" + (steps ? "\n" + steps : "")
      : steps || (verified ? "原异常操作已复测通过。" : "请在预览中复测原操作。"),
  };
}
