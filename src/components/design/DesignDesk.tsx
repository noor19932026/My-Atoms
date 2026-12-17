"use client";

import { useEffect, useRef, useState } from "react";
import { Icon, Mark } from "../StudioIcons";
import StudioDialog from "../StudioDialog";
import { RequestFeedback } from "../RunHistory";
import InviteControl from "../InviteControl";
import { MessageFooter, UserMessage } from "../MessageFooter";
import BriefPanel from "./BriefPanel";
import { activeRevision, discussionLabel } from "./client";
import DiscussionHistory from "./DiscussionHistory";
import { AnswerActions, Questions, useAnswers } from "./Question";
import { useDiscussion } from "./useDiscussion";
import { ChatFiles } from "../ChatFiles";

const actions = {
  load: "正在读取讨论…", messages: "正在处理你的回复…", plan: "正在整理方案…",
  cancel: "正在取消讨论…", confirm: "正在创建项目…", opening: "正在进入工作台…",
};

export default function DesignDesk({ modelName, access }: { modelName: string | null; access?: import("@/lib/invite").InviteAccess }) {
  const viewer = access === "viewer";
  const { uploads, session, busy, issue, reply, setReply, sending, open, leave, submit, retry, waitingForAnswer, failedAction } =
    useDiscussion(!!modelName);
  const [history, setHistory] = useState(false);
  const [cancel, setCancel] = useState(false);
  const [pane, setPane] = useState<"chat" | "brief">("chat");
  const feed = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const archived = session?.status === "cancelled" || session?.status === "handed_off";
  const current = !!session && activeRevision(session) && !waitingForAnswer && !failedAction;
  const ready = current && session?.status === "pending_confirmation" && !!modelName;
  const mustResend = failedAction === "messages" || !!session?.pendingMessage;
  const locked = !!busy || !!issue?.reload || uploads.pending;
  const questions = current && !archived && modelName ? session.questions : [];
  const draft = useAnswers(`${session?.id}:${session?.revision}`, questions, reply);
  const { message } = draft;
  const hasDraft = !!message || !!uploads.payload && uploads.active.key !== uploads.last.key;
  const canSend = !!message && !locked && message.length <= 4000;
  const leaving = busy === "confirm" || busy === "opening" || busy === "cancel";

  useEffect(() => {
    setPane(ready || archived ? "brief" : "chat");
  }, [session?.id, session?.revision, ready, archived]);

  useEffect(() => {
    const log = feed.current;
    if (!log) return;
    const first = log.querySelector(".design-question");
    log.scrollTop = first ? first.getBoundingClientRect().top - log.getBoundingClientRect().top + log.scrollTop - 12
      : log.scrollHeight;
  }, [session, busy, pane]);

  function edit() {
    setPane("chat");
    requestAnimationFrame(() => input.current?.focus());
  }
  function send() {
    if (!canSend) return;
    // On failure useDiscussion restores the complete message as editable text.
    submit("messages", message);
    draft.clear();
  }

  return <div className="design-desk">
    <header className="design-header">
      <button className="desk-back" aria-label="返回直接开发" disabled={leaving} onClick={leave}>
        <Mark size={24}/><Icon name="next" size={15}/><span>返回直接开发</span>
      </button>
      <div className="desk-name">需求讨论</div>
      {session && <span className={"discussion-status " + (current || archived ? session.status : "clarifying")}>
        {waitingForAnswer ? "整理中" : !archived && failedAction ? "待更新" :
          viewer ? "只读" : !archived && !modelName ? "模型未配置" : discussionLabel(session)}
      </span>}
      <div className="spacer"/>
      <button className="plain-btn desk-history" aria-label="讨论历史" onClick={() => setHistory(true)} disabled={!!busy}>
        <Icon name="history" size={16}/><span>讨论历史</span>
      </button>
      <InviteControl access={access}/>
      {!viewer && session && !archived && <button className="btn btn-sm" onClick={() => setCancel(true)} disabled={locked && !waitingForAnswer}>取消讨论</button>}
    </header>
    {issue && <div className="discussion-error" role="alert">
      <span>{issue.text}</span>
      {(issue.reload || issue.command) && <button className="btn btn-sm" disabled={!!busy} onClick={retry}>
        {issue.reload ? "重新同步" : "重试"}</button>}
    </div>}
    {!session ? <main className="blank">
      {busy ? <RequestFeedback text={actions[busy]}/> : <>
        <Icon name="plan" size={32}/><strong>没有打开的讨论</strong>
        <button className="btn btn-primary" onClick={() => setHistory(true)}>查看讨论历史</button>
      </>}
    </main> : <>
      <nav className="discussion-tabs" aria-label="讨论视图">
        <button aria-pressed={pane === "chat"} onClick={() => setPane("chat")}>对话</button>
        <button aria-pressed={pane === "brief"} onClick={() => setPane("brief")}>{ready ? "查看方案" : "需求草稿"}</button>
      </nav>
      <main className={"design-body show-" + pane} aria-busy={!!busy}>
        <section className="design-chat" aria-label="需求对话">
          <div className="design-section-head">
            <h2><Icon name="spark"/>讨论记录</h2>
            <small>{viewer ? "只读模式" : modelName ? modelName + " · 确认后才会开发" : "模型未配置"}</small>
          </div>
          <div className="discussion-feed" ref={feed} role="log" aria-label="讨论消息">
            {session.messages.map((m, i) => {
              const request = session.messages[i - 1];
              // 旧讨论的两条消息共用落库时间，不据此推算耗时。
              const duration = request?.role === "user" && m.ts > request.ts ? m.ts - request.ts : undefined;
              return <div className={"design-line " + m.role} key={m.id}>
                {m.role === "user" ? <UserMessage text={m.text} className="design-bubble"/> : <>
                  <span className="agent-name"><span className="bot"><Icon name="spark" size={15}/></span>Atoms Mini</span>
                  <div className="design-bubble">{m.text}</div>
                  <MessageFooter text={m.text} finishedAt={m.ts} durationMs={duration} usage={m.usage}/>
                </>}
              </div>;
            })}
            {!busy && <Questions draft={draft} locked={locked}/>}
            {sending && <div className="design-line user"><div className="design-bubble">{sending}</div></div>}
            {busy && <RequestFeedback text={actions[busy]}/>}
          </div>
          {viewer ? <p className="discussion-archive">输入邀请码后即可发起讨论、修改方案和确认开发。</p> : !archived && !modelName ? <p className="discussion-archive">模型未配置。可以查看历史消息，配置服务端模型后请刷新。</p> :
            !archived ? <div className="discussion-compose">
            {!ready && !mustResend && !waitingForAnswer && <div className="discussion-actions">
              <AnswerActions draft={draft} locked={locked}/>
              <button className="chip mobile-plan" disabled={locked || hasDraft} onClick={() => submit("plan")}>
                <Icon name="plan" size={14}/>{current ? "整理方案" : "用 AI 重新整理"}</button>
            </div>}
            {mustResend && !waitingForAnswer && <p className="pending-reply">上次修改尚未完成，请核对后重新发送。</p>}
            <form {...uploads.handlers(locked)} onSubmit={e => { e.preventDefault(); send(); }}>
              <ChatFiles files={uploads} disabled={locked}/>
              <textarea ref={input} aria-label="讨论回复" value={reply} readOnly={locked}
                placeholder={questions.length ? "可以逐题选择，也可以在这里写下你的想法…" :
                  ready ? "想修改哪些功能、界面或验收要求？" : "写下你的回答，或补充使用场景…"}
                onChange={e => setReply(e.target.value)} onKeyDown={e => {
                  if (!questions.length && e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    send();
                  }
                }}/>
              <div><small className={message.length > 4000 ? "reply-limit" : undefined}>
                {message.length > 3500 ? message.length + " / 4000" :
                  questions.length ? "点击发送，一起提交回复" : modelName + " · AI 讨论"}</small>
                <button className="btn btn-primary" disabled={!canSend}>发送 <Icon name="send" size={15}/></button>
              </div>
            </form>
          </div> : <p className="discussion-archive">讨论已结束，历史消息仅供查看。</p>}
        </section>
        <BriefPanel session={session} locked={locked} hasDraft={hasDraft} attachmentCount={uploads.active.items.length} editing={edit} confirming={busy === "confirm" || busy === "opening"}
          available={!!modelName} current={current} mustResend={mustResend}
          loading={waitingForAnswer} confirm={() => submit("confirm")} planning={() => submit("plan")}/>
      </main>
    </>}
    {history && <DiscussionHistory current={session?.id} choose={id => { setHistory(false); open(id); }} close={() => setHistory(false)}/>}
    {cancel && <StudioDialog title="取消这次讨论？" close={() => setCancel(false)}>
      <div className="discussion-cancel">
        <p>取消后可以在讨论历史中查看记录，不能继续修改，也不会创建项目。若想稍后继续，可直接返回首页。</p>
        <div className="chips">
          <button className="btn" onClick={() => setCancel(false)}>继续讨论</button>
          <button className="btn" disabled={locked && !waitingForAnswer} onClick={() => { setCancel(false); submit("cancel"); }}>确认取消</button>
        </div>
      </div>
    </StudioDialog>}
  </div>;
}
