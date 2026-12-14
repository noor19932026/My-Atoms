import type { DebugDiagnosis, DebugEvidence } from "@/lib/debug/types";
import styles from "./debug.module.css";

export const diagnosisQuestion = "本次调试的故障是什么原因？请只读分析已有证据，先不改。";

export const evidenceSource: Record<DebugEvidence["source"], string> = {
  feedback: "用户反馈", preview: "作者预览", service: "调试服务", source: "源码",
  browser: "隔离浏览器", verification: "复测",
};

const status: Record<DebugDiagnosis["reproduction"], string> = {
  reproduced: "原版已复现", not_reproduced: "本次未复现", unverified: "原版未验证",
};

const confidence = { confirmed: "已证实", suspected: "推测", insufficient: "证据不足" };

type Location = NonNullable<DebugEvidence["location"]>;

export function EvidenceList({ evidence, locate, canLocate }: {
  evidence: DebugEvidence[];
  locate?: (location: Location) => void;
  canLocate?: (location: Location) => boolean;
}) {
  return <ul className={styles.evidence}>
    {evidence.map((entry, index) => {
      const location = entry.location;
      const coordinate = location && [location.file, location.line, location.column].filter(Boolean).join(":");
      return <li key={entry.id}>
        <small>证据 {index + 1} · {evidenceSource[entry.source]}
          {entry.step !== undefined && " · 步骤 " + entry.step}</small>
        <div>{entry.summary}</div>
        {entry.code && <code>{entry.code}</code>}
        {location && (locate && canLocate?.(location)
          ? <button type="button" onClick={() => locate(location)} aria-label={"定位源码 " + coordinate}>{coordinate}</button>
          : <code>{coordinate}</code>)}
      </li>;
    })}
  </ul>;
}

export function Diagnosis({ diagnosis, locate, canLocate, ask, disabled }: {
  diagnosis: DebugDiagnosis;
  locate?: (location: Location) => void;
  canLocate?: (location: Location) => boolean;
  ask?: () => void;
  disabled?: boolean;
}) {
  const positions = new Map(diagnosis.evidence.map((entry, index) => [entry.id, index + 1]));
  return <div className={styles.diagnosis} role="group" aria-label="故障诊断">
    <strong data-reproduction={diagnosis.reproduction}>{status[diagnosis.reproduction]}</strong>
    {diagnosis.reproduction === "not_reproduced" && <p>本轮检查条件下没有观察到该故障。</p>}
    {!!diagnosis.findings.length && <ul className={styles.findings}>
      {diagnosis.findings.map((finding, index) => {
        const refs = [...new Set(finding.evidenceIds.flatMap(id => positions.get(id) ?? []))];
        const supported = diagnosis.evidence.some(entry => finding.evidenceIds.includes(entry.id) && entry.source !== "feedback");
        const label = finding.status === "confirmed" && !supported ? "证据不足" : confidence[finding.status];
        return <li key={index}>
          <strong>{label}</strong>　{finding.summary}
          {!!refs.length && <small> · 证据 {refs.join("、")}</small>}
        </li>;
      })}
    </ul>}
    {!diagnosis.findings.length && <p>还没有可展示的原因结论。</p>}
    {!!diagnosis.evidence.length && <details>
      <summary>诊断证据 · {diagnosis.evidence.length} 条</summary>
      <EvidenceList evidence={diagnosis.evidence} locate={locate} canLocate={canLocate}/>
    </details>}
    {diagnosis.next && <p><b>下一步</b>　{diagnosis.next}</p>}
    {ask && <button type="button" onClick={ask} disabled={disabled}>在对话中询问原因</button>}
  </div>;
}
