import type { Proposal } from "@/lib/review";
import styles from "./CandidateChecks.module.css";

const results = { passed: "已通过", failed: "已失败", needs_review: "未验证", skipped: "未验证" };
const titles = {
  checked: "本次检查通过", trial: "部分效果未验证", failed: "检查未通过",
  blocked: "检查受阻", unverified: "缺少验证记录",
};

// Never infer verification from a successful build, a preview load, or a count of generated changes.
export function candidateChecks(proposal: Proposal) {
  const report = proposal.verification;
  const evidence = proposal.evidence;
  const checks = report?.checks ?? [];
  const failed = report?.outcome === "failed" || checks.some(row => row.status === "failed");
  const pending = checks.filter(row => row.status !== "passed" && row.status !== "failed");
  const state = failed ? "failed" : evidence?.state === "blocked" ? "blocked" :
    proposal.manualReview || evidence?.state === "trial" || report?.outcome === "partial" || pending.length ? "trial" :
      evidence?.state ?? (report?.outcome === "checked" ? "checked" : "unverified");
  const blocked = state === "failed" || state === "blocked";
  // Earlier ordinary proposals did not require a trial. Preserve the original confirmation flow.
  const trial = state === "trial" && !!(evidence || proposal.manualReview);
  const counts = {
    passed: checks.filter(row => row.status === "passed").length,
    failed: checks.filter(row => row.status === "failed").length,
    pending: pending.length,
  };
  return { state, blocked, trial, checks, pending, counts } as const;
}

export function CandidateTargets({ proposal }: { proposal: Proposal }) {
  const goals = proposal.evidence?.goals ?? [];
  const preserve = proposal.evidence?.preserve ?? [];
  const layout = proposal.verification?.layout;
  if (!goals.length && !preserve.length && !layout) return <p><span className="muted">原始需求 · </span>{proposal.prompt}</p>;
  return <div className={styles.targets} data-candidate-targets>
    {!!goals.length && <>
      <strong>本轮目标</strong>
      <ol>{goals.map((text, index) => <li key={index}>{text}</li>)}</ol>
    </>}
    {layout && (layout.size || layout.fit) && <p data-layout-target>
      <strong>{layout.viewport === "mobile" ? "手机" : "桌面"}目标</strong>
      {layout.size && <> · {layout.selected || "选区"} {layout.baseline && layout.baseline.replace("x", " × ") + " → "}
        {layout.size.replace("x", " × ")} px</>}
      {layout.fit && " · 整页适配首屏"}
    </p>}
    {!!preserve.length && <p><strong>需要保留</strong> · {preserve.join("、")}</p>}
    {!goals.includes(proposal.prompt) && <details>
      <summary>查看修改说明</summary><p>{proposal.prompt}</p>
    </details>}
  </div>;
}

export default function CandidateChecks({ proposal, review }: {
  proposal: Proposal; review: ReturnType<typeof candidateChecks>;
}) {
  const { state, checks, counts, blocked, trial } = review;
  const report = proposal.verification;
  if (!report && !proposal.evidence && !proposal.manualReview) return null;
  // A repair's dedicated replay panel already describes the original exception and its evidence.
  if (proposal.repair && !report && !blocked && !trial) return null;
  const summary = blocked && report?.outcome !== "failed" ? undefined : report?.message || proposal.manualReview;
  return <div className={styles.card} data-candidate-state={state} data-verification={report?.outcome}>
    <div role="status">
      <strong>{titles[state]}</strong>
      {summary && <p>{summary}</p>}
      {blocked && <p>无法应用这份方案。请查看检查记录并调整需求。</p>}
      {trial && <p>请在预览中试用后决定是否应用。</p>}
      {state === "unverified" && <p>没有可核查的运行结果，请在预览中确认实际效果。</p>}
    </div>
    {!!checks.length && <details open={counts.pending > 0 || counts.failed > 0}>
      <summary>检查明细 · {counts.passed} 项通过{counts.pending > 0 && " · " + counts.pending + " 项未验证"}
        {counts.failed > 0 && " · " + counts.failed + " 项失败"}</summary>
      {checks.map((row, index) => <details key={row.id + index} className={styles.item} data-check-status={row.status}>
        <summary><span>{row.role === "regression" ? "回归" : "目标"} · {row.title}</span>
          <b>{results[row.status] ?? "未验证"}</b>
        </summary>
        <p>期望 · {row.expected || "未记录"}</p>
        <p>{row.status === "passed" || row.status === "failed" ? "实测" : "记录"} · {row.actual || "暂无可核实的结果"}</p>
      </details>)}
    </details>}
  </div>;
}
