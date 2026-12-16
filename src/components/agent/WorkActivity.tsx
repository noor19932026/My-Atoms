"use client";

import type { PartialResult, useWorkActivity } from "./useWorkActivity";
import { Icon } from "../StudioIcons";
import styles from "./WorkActivity.module.css";

type Work = ReturnType<typeof useWorkActivity>;

function Items({ title, rows }: { title: string; rows: string[] }) {
  if (!rows.length) return null;
  return <div><strong>{title} · {rows.length} 项</strong>
    <ul>{rows.map((row, i) => <li key={i}>{row}</li>)}</ul></div>;
}

export function WorkProgress({ work, rebuild }: {
  work: Work;
  rebuild?: (report: PartialResult) => void;
}) {
  const { task, notice, partial, answer, error } = work;
  if (!task && !notice && !partial && !error && !answer) return null;
  return <section className={styles.report} aria-label={task ? "在途任务" : partial ? "部分成果" : "任务结果"}
    data-activity={task?.status ?? "finished"}>
    <header>
      <strong>{task ? "本轮任务 · 第 " + task.revision + " 版要求" : partial ? "部分成果" : "任务结果"}</strong>
      {!task && <button type="button" className="icon-btn" aria-label="收起任务结果" onClick={work.clear}>
        <Icon name="close" size={15}/></button>}
    </header>
    {task && <p className={styles.summary}>{task.prompt}</p>}
    <p role="status">{task?.summary ?? notice}</p>
    {answer && <p className={styles.answer}>{answer}</p>}
    {error && <p role="alert">{error}</p>}
    {partial && <>
      <Items title="已通过" rows={partial.passed}/>
      <Items title="未通过" rows={partial.failed}/>
      <Items title="未验证" rows={partial.unverified}/>
      {partial.keep.length > 0 ? <>
        <Items title="重新生成时保留" rows={partial.keep}/>
        <Items title="不包含" rows={partial.exclude}/>
        <small>按保留目标重新生成并验证独立方案。需再次确认才会更新草稿。</small>
        <button type="button" className="btn btn-sm" disabled={!rebuild} onClick={() => rebuild?.(partial)}>
          按保留目标重新生成
        </button>
      </> : <small>当前无法单独交付已通过的部分。可以补充要求后继续。</small>}
    </>}
  </section>;
}

export function WorkControls({ work, enabled, reading, expand }: {
  work: Work; enabled: boolean; reading: boolean; expand: () => void;
}) {
  const { task, input, stopping, submitting } = work;
  if (!task) return null;
  const waiting = stopping || submitting || task.status === "checking";
  const long = input.trim().length > 4000;
  return <div className="composer">
    <div className="chat-box">
      <small className="discussion-mode" role="status">{stopping ? "正在确认停止结果…" :
        work.disconnected ? "进度连接中断，正在重连…" : waiting ? "正在处理补充消息…" :
          "可以补充要求、纠正目标，或询问当前进度。"}</small>
      <textarea aria-label="补充或追问" value={input} readOnly={waiting || !enabled}
        placeholder="补充要求或询问进度…" onChange={event => work.edit(event.target.value)}
        onKeyDown={event => {
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && enabled) {
            event.preventDefault();
            void work.send();
          }
        }}/>
      {long && <small role="alert">请将补充消息缩短至 4000 字以内。</small>}
      <div className="composer-row">
        <button className="btn btn-sm" type="button" disabled={stopping} onClick={work.stop}>停止任务</button>
        <button className="plain-btn chat-expand" type="button" onClick={expand} aria-expanded={reading}>
          {reading ? "收起" : "展开"}
        </button>
        <button className="btn btn-sm btn-primary" type="button" disabled={!enabled || waiting || long || !input.trim()}
          onClick={work.send}>发送补充</button>
      </div>
    </div>
  </div>;
}
