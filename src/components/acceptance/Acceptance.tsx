"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import StudioDialog from "../StudioDialog";
import { Icon } from "../StudioIcons";
import { inProgress, interrupted, outcome, readReport, repairDraft, type Report } from "./report";
import styles from "./Acceptance.module.css";

const titles = {
  queued: "等待验收", running: "正在验收", passed: "全部通过", failed: "验收失败", needs_review: "需要复核",
  superseded: "验收已失效", timed_out: "验收已超时",
};
const labels = { pending: "待检查", passed: "通过", failed: "失败", skipped: "未验证" };
const time = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
});

type Props = {
  projectUrl: string;
  versionId?: string;
  version: number;
  busy: boolean;
  repairBlocked?: string;
  remaining: number;
  onDraft: (text: string) => void;
};

function Results({ report, previous }: { report: Report; previous: Report | null }) {
  const running = inProgress(report);
  const checks = report.checks;
  const passed = checks.filter(c => c.status === "passed").length;
  const failed = checks.filter(c => c.status === "failed").length;
  const pending = running ? checks.filter(c => c.status === "pending").length : 0;
  const unverified = checks.length - passed - failed - pending;
  const status = outcome(report);
  const finished = running ? undefined : report.finishedAt;
  if (interrupted(report)) return <div className={styles.summary} data-status={status} role="status">
    <strong><Icon name="history"/>{titles[status]}</strong>
    <p>{status === "superseded" ? "草稿或任务已变更，旧结果不再适用。请重新验收当前版本。" :
      "任务未在规定时间内完成，无法确认检查结果。请重新验收。"}</p>
    <small>开始于 {time.format(report.startedAt)} · 北京时间</small>
  </div>;
  const prior = previous && !interrupted(previous) && !running
    ? new Map(previous.checks.map(item => [item.id, item.status])) : undefined;
  return <>
    <div className={styles.summary} data-status={status} role="status">
      <strong>{running ? <i className="spinner"/> : <Icon name={status === "passed" ? "check" : "plan"}/>}
        {titles[status]}</strong>
      <p>通过 {passed} · 失败 {failed} · 未验证 {unverified}{running && ` · 待检查 ${pending}`}</p>
      {running && <progress aria-label="验收进度" max={checks.length || 1}
        value={checks.length && status === "running" ? checks.length - pending : undefined}/>}
      <small>{finished === undefined ? "开始" : "完成"}于 {time.format(finished ?? report.startedAt)} · 北京时间</small>
    </div>
    <h3>检查清单</h3>
    {!checks.length && <p className={styles.note}>{running ? "正在准备检查项…" : "本次没有可核对的检查项，请手动验证。"}</p>}
    <ul className={styles.list}>
      {checks.map((check, i) => {
        const state = check.status === "pending" && !running ? "skipped" : check.status;
        const last = prior?.get(check.id);
        const change = last === "failed" && state === "passed" ? "上次失败，本次已通过" :
          last === "passed" && state === "failed" ? "上次通过，本次失败" :
          last === "failed" && state === "failed" ? "复验仍未通过" : "";
        return <li key={check.id + ":" + i}>
          <div><b>{check.title}</b><span data-status={state}>{labels[state]}</span></div>
          {change && <small>{change}</small>}
          {check.detail && <p>{check.detail}</p>}
          {!check.detail && state === "failed" && <p>未返回失败详情，请结合预览和诊断排查。</p>}
        </li>;
      })}
    </ul>
  </>;
}

export default function Acceptance({ projectUrl, versionId, version, busy, repairBlocked, remaining, onDraft }: Props) {
  const [open, setOpen] = useState(false);
  const [report, setReport] = useState<Report | null>(null);
  const [previous, setPrevious] = useState<Report | null>(null);
  const [pending, setPending] = useState<"read" | "start" | "poll">();
  const [problem, setProblem] = useState("");
  const [old, setOld] = useState(false);
  const request = useRef<AbortController | null>(null);
  const url = projectUrl + "/acceptance";

  const load = useCallback(async (action: "read" | "start" | "poll") => {
    if (!versionId || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    const timeout = setTimeout(() => controller.abort(), 20000);
    setPending(action);
    setProblem("");
    try {
      const next = await readReport(url, controller.signal, action === "start" ? versionId : undefined);
      if (request.current !== controller) return;
      const mismatch = !!next && next.versionId !== versionId;
      setOld(mismatch);
      setReport(mismatch ? null : next);
    } catch (e) {
      if (request.current !== controller) return;
      setReport(null);
      setOld(false);
      setProblem(controller.signal.aborted ? "读取超时，请重新读取任务状态。" :
        e instanceof Error && !(e instanceof TypeError) ? e.message : "暂时无法连接验收服务。");
    } finally {
      clearTimeout(timeout);
      if (request.current === controller) {
        request.current = null;
        setPending(undefined);
      }
    }
  }, [url, versionId]);

  useEffect(() => {
    if (versionId) void load("read");
  },[versionId,load]);

  // Workspace keys this component by project and draft. Never reuse a request after switching drafts.
  useEffect(() => () => {
    request.current?.abort();
    request.current = null;
  }, []);

  useEffect(() => {
    if (!inProgress(report) || pending) return;
    const timer = setTimeout(() => void load("poll"), 2000);
    return () => clearTimeout(timer);
  }, [report, pending, load]);

  const reading = pending === "read" || pending === "start";
  const active = inProgress(report);
  const status = !reading && report ? outcome(report) : undefined;
  const repair = !reading && report ? repairDraft(report, version) : "";
  const reason = repairBlocked || (repair.length > remaining ? "输入框剩余字数不足，请先整理已有内容。" : "");
  return <>
    <button className={styles.trigger} aria-label="运行验收" title={status ? titles[status] : "运行验收"}
      aria-haspopup="dialog" onClick={() => { setOpen(true); void load("read"); }}>
      <Icon name="shield" size={15}/><span>{active ? "验收中" : status==="failed" ? "验收未通过" : status==="needs_review" ? "待核对" : "验收"}</span>
      {status && <i data-status={status}/>}
    </button>
    {open && <StudioDialog title="草稿验收" side close={() => setOpen(false)}>
      <div className={styles.panel}>
        <div className={styles.intro}>
          <b>{versionId ? `当前草稿 V${version}` : "暂无草稿"}</b>
          {versionId && <small>只检查当前版本</small>}
        </div>
        {!versionId ? <p className={styles.note}>生成第一个版本后即可运行验收。</p> :
          reading ? <p className={styles.note} role="status"><i className="spinner"/>
            {pending === "start" ? "正在提交验收任务…" : "正在读取验收结果…"}</p> :
          problem ? <p role="alert" className={styles.warning}>{problem}</p> :
          report ? <Results report={report} previous={previous?.id === report.id ? null : previous}/> :
          <div className={styles.empty}>
            <Icon name="plan" size={28}/>
            <strong>{old ? "返回的结果属于其他版本" : "当前版本尚未验收"}</strong>
            <p>{old ? "旧结果不适用于当前草稿，请重新验收。" : "运行后可逐项查看检查结果和失败原因。"}</p>
          </div>}
        {versionId && <footer className={styles.actions}>
          <p>{active ? "可关闭此窗口，验收会继续运行。" : busy ? "请等待当前操作完成。" :
            repair ? reason || "仅将失败摘要填入项目对话，确认内容后再手动发送。" :
            "验收不会修改草稿或发布应用。"}</p>
          <div>
            {problem || active ? <button className="btn" disabled={!!pending} onClick={() => void load("read")}>
              <Icon name="refresh" size={15}/>重新读取</button> :
            <button className={repair ? "btn" : "btn btn-primary"} disabled={busy || !!pending}
              onClick={() => { setPrevious(report); void load("start"); }}>
              {report || old ? "重新验收" : "开始验收"}
            </button>}
            {repair && <button className="btn btn-primary" disabled={!!reason || busy}
              onClick={() => { setOpen(false); onDraft(repair); }}>带入修复需求</button>}
          </div>
        </footer>}
      </div>
    </StudioDialog>}
  </>;
}
