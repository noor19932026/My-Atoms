"use client";

import { useRef, useState } from "react";
import type { RuntimeLog } from "@/lib/preview-log";
import type { RepairControls } from "./RuntimeLogPanel";
import StudioDialog from "./StudioDialog";
import styles from "./RuntimeLogPanel.module.css";

export default function RepairDialog({ log, source, version, repair, close }: {
  log: RuntimeLog;
  source?: string;
  version: number;
  repair: RepairControls;
  close: () => void;
}) {
  const sending = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const busy = pending || repair.busy;
  const blocked = repair.blocked || (!version || !source ? "无法读取当前草稿的 src/App.tsx，请刷新后重试。" : "");
  const frames = log.frames.map(({ file, line, column }) => ({ file, line, column }));

  async function send() {
    if (sending.current || busy || blocked) return;
    sending.current = true;
    setPending(true);
    setError("");
    try {
      await repair.submit({ ...log, frames });
      close();
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : "生成修复方案失败，请重试。");
    } finally {
      sending.current = false;
      setPending(false);
    }
  }

  return <StudioDialog title="让 AI 修复" close={() => { if (!sending.current) close(); }}>
    <div className={styles.review} aria-busy={pending}>
      <div className={styles.reviewBody}>
        <div>
          <b>{version ? "草稿 V" + version : "当前草稿"}</b> · 确认后，只将这条脱敏错误、调用栈中的文件名和行列号，以及
          <code> src/App.tsx </code>附行号的完整源码发送给已配置的模型。
        </div>
        <div className={styles.note}>
          请先检查源码中是否含有敏感信息。补丁或编译检查失败时，可能用相同材料再请求模型纠正。应用方案前需要你再次确认，不会自动发布。
        </div>
        <div>
          <b>错误信息</b>
          <div className={styles.errorText}>{log.message}</div>
        </div>
        <div>
          <b>调用栈位置</b>
          {frames.length ? <ol className={styles.frames}>
            {frames.map(({ file, line, column }, i) => <li key={i}><code>{file}:{line}:{column}</code></li>)}
          </ol> : <div className={styles.note}>这条错误没有可用的栈帧。</div>}
        </div>
        {source && <details className={styles.source}>
          <summary>查看完整源码 · src/App.tsx</summary>
          <pre tabIndex={0} aria-label="将发送的完整源码">{source}</pre>
        </details>}
      </div>
      <div className={styles.footer}>
        {error && <div role="alert" className={styles.failure}>{error}</div>}
        {blocked && !pending && <div role="status" className={styles.reason}>{blocked}</div>}
        <div className={styles.buttons}>
          <button type="button" className="btn" disabled={pending} onClick={close}>取消</button>
          <button type="button" className="btn btn-primary" disabled={busy || !!blocked} onClick={() => void send()}>
            {busy ? <><i className="spinner" aria-hidden="true"/>正在生成修复方案…</> : error ? "重新生成修复方案" : "发送并生成修复方案"}
          </button>
        </div>
      </div>
    </div>
  </StudioDialog>;
}
