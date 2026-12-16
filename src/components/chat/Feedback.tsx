import type { ChatLine } from "@/lib/types";
import { Icon } from "../StudioIcons";
import styles from "./Feedback.module.css";

export class RejectedMessage extends Error {
  constructor(public status: number, detail: string, public code?: string) {
    super(detail);
  }
}

export function messageIssue(error: unknown, accepted: boolean, hasDraft: boolean) {
  if (accepted || !(error instanceof RejectedMessage)) {
    return {
      title: accepted ? "工作台尚未同步" : "暂时无法确认处理结果",
      detail: accepted ? "服务器已响应，但未能读取最新项目。请先同步，避免重复提交。" :
        "没有收到可核对的响应。请检查连接并同步工作台，再决定是否重新发送。",
      sync: true,
    };
  }
  const { status, message } = error;
  if (error.code === "in_progress") return { title: "请求处理中", detail: message, sync: true };
  const validation = status === 422 && /校验|未通过|检查失败|不完整|未包含目标字段/.test(message);
  const model = /模型(?:暂时不可用|未配置|响应超时)|未配置或未启用模型|未能取得模型/.test(message);
  const title = validation ? "修改未通过校验" : model ? "模型请求未完成" :
    status === 429 ? "暂时无法处理" : status === 409 ? "请核对最新项目" : "本次请求未完成";
  const kept = hasDraft && [422, 429, 503].includes(status) && !/保持不变|已保留|未修改|未改动/.test(message);
  const detail = [message, kept && "本次请求未修改草稿。", validation && !/请|重试/.test(message) && "请缩小修改范围后重试。"];
  return { title, detail: detail.filter(Boolean).join("\n"), sync: status === 409 };
}

export function Reply({ line }: { line: ChatLine }) {
  const kind = line.exchangeKind;
  if (!kind || kind === "clarify") return <div className="bubble">{line.text}</div>;
  const label = kind === "unsupported" ? "需调整需求" : kind === "unchanged" ? "草稿未变更" :
    line.source ? "应用答疑" : "说明";
  return <div className={styles.reply} data-feedback={kind}>
    <strong><Icon name={kind === "answer" ? "help" : "plan"} size={14}/>{label}</strong>
    <div className="bubble">{line.text}</div>
  </div>;
}

export function Issue({ issue, dismiss, sync, busy }: {
  issue: ReturnType<typeof messageIssue>; dismiss: () => void; sync: () => void; busy: boolean;
}) {
  return <div className={"request-error " + styles.error} role="alert">
    <div>
      <strong>{issue.title}</strong>
      <p>{issue.detail}</p>
      {issue.sync && <button type="button" className="btn btn-sm" disabled={busy} onClick={sync}>重新同步</button>}
    </div>
    <button className="icon-btn" aria-label="关闭错误提示" onClick={dismiss}><Icon name="close" size={15}/></button>
  </div>;
}
