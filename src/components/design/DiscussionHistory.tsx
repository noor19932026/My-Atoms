"use client";

import { useEffect, useState } from "react";
import StudioDialog from "../StudioDialog";
import { Icon } from "../StudioIcons";
import { designRequest, designRoot, discussionLabel, type Discussion } from "./client";

export default function DiscussionHistory({ current, choose, close }: {
  current?: string; choose: (id: string) => void; close: () => void;
}) {
  const [sessions, setSessions] = useState<Discussion[]>();
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void designRequest<{ sessions: Discussion[] }>(designRoot, undefined, controller.signal)
      .then(data => {
        if (!controller.signal.aborted) setSessions([...data.sessions].sort((a, b) => b.updatedAt - a.updatedAt));
      }).catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [retry]);

  return <StudioDialog title="讨论历史" close={close} side>
    <div className="design-history">
      {error ? <div role="alert" className="blank">{error}
        <button className="btn" onClick={() => { setError(""); setRetry(n => n + 1); }}>重试</button>
      </div> : !sessions ? <div className="blank" role="status"><i className="spinner"/>正在读取讨论…</div> :
        !sessions.length ? <div className="blank"><Icon name="plan" size={26}/>还没有需求讨论</div> : <>
          <p>仅显示当前工作区的讨论，最近更新的排在前面。</p>
          {sessions.map(s => <button key={s.id} aria-current={current === s.id} onClick={() => choose(s.id)}>
            <Icon name={s.project ? "layers" : "plan"}/>
            <span><strong>{s.needsRevision || s.pendingMessage ? "最新需求待整理" : s.brief.title || s.brief.goal || "未命名讨论"}</strong>
              <span className="history-excerpt">{s.pendingMessage || [...s.messages].reverse().find(m => m.role === "user")?.text}</span>
              <small>{new Date(s.updatedAt).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai",
                month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })} · {discussionLabel(s)}</small>
            </span>
            <Icon name="next" size={15}/>
          </button>)}
        </>}
    </div>
  </StudioDialog>;
}
