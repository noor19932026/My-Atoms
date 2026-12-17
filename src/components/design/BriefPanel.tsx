import { appPath } from "@/lib/app-path";
import type { DesignBrief, DesignSession } from "@/lib/design/types";
import { Icon } from "../StudioIcons";
import { CopyMessage } from "../MessageFooter";

const kinds: Record<DesignBrief["kind"], string> = {
  game: "单机游戏", site: "网站", tool: "交互工具", data: "数据应用", general: "Web 应用",
};

function briefText(brief: DesignBrief) {
  const sections = [
    ["产品目标", brief.goal], ["使用者", brief.audience], ["核心功能", ...brief.features],
    ["验收标准", ...brief.acceptanceCriteria], ["界面与交互", brief.design],
    ["默认假设", ...brief.assumptions], ["限制条件", ...brief.constraints], ["暂不包含", ...brief.outOfScope],
    ["待明确的问题", ...brief.openQuestions],
  ];
  return [brief.title, ...sections.filter(s => s[1]).map(s => s.join("\n"))].filter(Boolean).join("\n\n");
}

function Details({ title, items, checks }: { title: string; items: string[]; checks?: boolean }) {
  if (!items.length) return null;
  return <section className="brief-section">
    <h3>{title}</h3>
    <ul>{items.map((text, index) => <li key={index}>
      {checks ? <Icon name="check" size={15}/> : <i/>}
      <span>{text}</span>
    </li>)}</ul>
  </section>;
}

export default function BriefPanel({ session, locked, hasDraft, attachmentCount, editing, confirm, planning, confirming, loading,
  available, current, mustResend }: {
  session: DesignSession; locked: boolean; hasDraft: boolean; attachmentCount: number; editing: () => void;
  confirm: () => void; planning: () => void; confirming: boolean; loading: boolean;
  available: boolean; current: boolean; mustResend: boolean;
}) {
  const { brief, status, source } = session;
  const ready = status === "pending_confirmation";
  const archived = status === "cancelled" || status === "handed_off";
  if (!archived && (!current || !available)) {
    const legacy = source === "rules";
    return <section aria-label="需求方案" className="design-brief">
      <div className="design-section-head"><h2><Icon name="plan"/>需求方案</h2></div>
      <div className="brief-scroll brief-placeholder" role="status">
        {loading ? <i className="spinner"/> : <Icon name="plan" size={25}/>}
        <h3>{loading ? "正在分析最新需求" : !available ? "模型未配置" :
          mustResend ? "等待重新发送" : legacy ? "历史讨论需要重新整理" : "最新方案尚未生成"}</h3>
        <p>{loading ? "AI 回复后，这里会显示更新后的功能、界面和验收标准。" :
          !available ? "历史记录已保留，配置服务端模型后才能继续讨论和开发。" :
          mustResend ? "上次修改未完成，原方案已停止使用。请核对输入并重新发送。" :
          legacy ? "这份讨论使用过本地规则。请描述最新需求，或让 AI 重新整理讨论记录。" :
          "原方案已停止使用。请补充需求，或重新整理本次讨论。"}</p>
        {!loading && available && <button className="btn btn-primary" disabled={locked}
          onClick={mustResend || hasDraft ? editing : planning}>
          {mustResend || hasDraft ? "核对输入" : "用 AI 重新整理"}
        </button>}
      </div>
    </section>;
  }
  return <section aria-label="需求方案" className="design-brief">
    <div className="design-section-head">
      <h2><Icon name="plan"/>{ready ? "待确认方案" : archived ? "历史方案" : "需求草稿"}</h2>
      <div className="spacer"/>
      <CopyMessage label="复制需求方案" text={briefText(brief)}/>
      <span className="brief-source">{source === "llm" ? "AI 生成" : "历史本地记录"}</span>
    </div>
    <article className="brief-scroll" key={session.id + "-" + session.revision}>
      <div className="brief-caption">
        <span>{kinds[brief.kind]}</span>
        <small>第 {session.revision} 次修订</small>
      </div>
      <h1>{brief.title || "待明确的应用"}</h1>
      <section className="brief-section">
        <h3>产品目标</h3>
        <p>{brief.goal || "从对话中确认应用要解决的问题。"}</p>
      </section>
      {brief.audience && <section className="brief-section"><h3>使用者</h3><p>{brief.audience}</p></section>}
      <div className="brief-priorities">
        <Details title="核心功能" items={brief.features}/>
        <Details title="验收标准" items={brief.acceptanceCriteria} checks/>
      </div>
      {brief.design && <section className="brief-section"><h3>界面与交互</h3><p>{brief.design}</p></section>}
      <Details title="默认假设" items={brief.assumptions}/>
      <Details title="限制条件" items={brief.constraints}/>
      <Details title="暂不包含" items={brief.outOfScope}/>
      {!archived && !ready && <div className="brief-questions">
        <Details title="待明确的问题" items={brief.openQuestions.length ? brief.openQuestions : session.questions.map(q => q.question)}/>
        <p>回复讨论中的问题后，这里会同步更新功能、默认假设和验收标准。</p>
      </div>}
    </article>
    <footer className="brief-footer">
      {archived ? <>
        <small>{status === "cancelled" ? "讨论已取消，记录仅供查看。" : "方案已交给工作台，后续可在项目中继续修改。"}</small>
        {session.project && <a className="btn btn-primary" href={appPath("/w/" + session.project.slug)}>打开项目 <Icon name="arrow" size={15}/></a>}
      </> : ready ? <>
        <p>{hasDraft ? "有未发送的补充内容，请先发送或清空。" : attachmentCount
          ? "确认后将连同 " + attachmentCount + " 个已选附件一起发送给开发模型。" : "确认后将创建项目并开始首次生成。"}</p>
        <div>
          <button className="btn" onClick={editing} disabled={locked}>继续调整</button>
          <button className="btn btn-primary" onClick={confirm} disabled={locked || hasDraft}>
            {confirming ? <><i className="spinner"/>正在创建项目…</> : <>确认开发 <Icon name="arrow" size={16}/></>}
          </button>
        </div>
      </> : <>
        <small>{hasDraft ? "有未发送的回复，请先发送或清空。" : "确认前不会创建项目。"}</small>
        <div>
          <button className="btn" disabled={locked} onClick={editing}>继续讨论</button>
          <button className="btn btn-primary" disabled={locked || hasDraft} onClick={planning}>整理方案</button>
        </div>
      </>}
    </footer>
  </section>;
}
