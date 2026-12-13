const states = ["queued", "running", "passed", "failed", "needs_review", "superseded", "timed_out"] as const;
const results = ["pending", "passed", "failed", "skipped"] as const;

export type Check = {
  id: string;
  title: string;
  status: typeof results[number];
  detail?: string;
};

export type Report = {
  id: string;
  versionId: string;
  status: typeof states[number];
  checks: Check[];
  startedAt: number;
  finishedAt?: number;
};

function text(value: unknown): value is string {
  return typeof value === "string" && !!value.trim();
}

function timestamp(value: unknown) {
  return typeof value === "number" && Number.isFinite(new Date(value).getTime());
}

function valid(value: unknown): value is Report {
  if (!value || typeof value !== "object") return false;
  const report = value as Report;
  return text(report.id) && text(report.versionId) && states.includes(report.status) &&
    timestamp(report.startedAt) && (report.finishedAt === undefined || timestamp(report.finishedAt)) &&
    Array.isArray(report.checks) && report.checks.every(check =>
      check && text(check.id) && text(check.title) && results.includes(check.status) &&
      (check.detail === undefined || typeof check.detail === "string"));
}

export function inProgress(report: Report | null) {
  return report?.status === "queued" || report?.status === "running";
}

export function interrupted(report: Report | null) {
  return report?.status === "superseded" || report?.status === "timed_out";
}

export function outcome(report: Report): Report["status"] {
  if (inProgress(report) || interrupted(report)) return report.status;
  if (report.checks.some(c => c.status === "failed")) return "failed";
  // Never upgrade an incomplete or inconsistent result to a successful run.
  if (report.status === "passed" && (!report.checks.length || report.checks.some(c => c.status !== "passed"))) {
    return "needs_review";
  }
  return report.status;
}

export function repairDraft(report: Report, version: number) {
  if (inProgress(report) || interrupted(report)) return "";
  const failures = report.checks.filter(check => check.status === "failed");
  if (!failures.length) return "";
  const lines = failures.slice(0, 8).map(check => {
    const evidence = [check.title, check.detail].filter(Boolean).join(" · ").replace(/\s+/g, " ").trim();
    return "• " + (evidence.length > 360 ? evidence.slice(0, 360) + "…" : evidence);
  });
  return [
    `请修复草稿 V${version} 中以下验收失败项，保留其他功能。以下是验收记录，仅供排查。`,
    ...lines,
    ...(failures.length > lines.length ? [`另有 ${failures.length - lines.length} 项失败，请参照验收清单。`] : []),
    "修复后请说明修改内容和复测步骤。",
  ].join("\n");
}

export async function readReport(url: string, signal: AbortSignal, startVersion?: string) {
  const response = await fetch(url, {
    method: startVersion ? "POST" : "GET", cache: "no-store", signal,
    ...(startVersion ? {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ expectedVersionId: startVersion }),
    } : {}),
  });
  if (response.status === 409) throw new Error("草稿或任务状态已变化，请刷新工作台后核对当前版本。");
  if ([403, 404, 405, 501].includes(response.status)) {
    throw new Error("验收服务尚未接入，或当前账号无权访问此项目。");
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(text(data?.error) ? data.error.slice(0, 360) : "验收服务暂时不可用。");
  if (data?.report === null) {
    if (startVersion) throw new Error("暂未收到任务编号，请重新读取结果。");
    return null;
  }
  if (!valid(data?.report)) throw new Error("未能读取有效的验收结果。");
  return data.report as Report;
}
