"use client";

import { useState } from "react";
import StudioDialog from "./StudioDialog";
import { Icon } from "./StudioIcons";
import type { VersionLite } from "./RunHistory";

export default function HistoryPreview({ version, number, projectUrl, close, history, cite, web }: {
  web?: boolean; version: VersionLite; number: number; projectUrl: string; close: () => void; history: () => void;
  cite?: () => void;
}) {
  const [mobile, setMobile] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(true);
  const path = projectUrl + "/versions/" + encodeURIComponent(version.id) + "/preview";
  // Keep the draft iframe and its diagnostic bridge completely separate.
  return <StudioDialog title={"历史版本 V" + number + " · 只读预览"} close={close}>
    <div className="history-viewer">
      <div className="history-tools">
        <strong title={version.label}>{version.label}</strong>
        <div className="tabs">
          <button className="tab" aria-pressed={!mobile} onClick={() => setMobile(false)}><Icon name="desktop" size={15}/>桌面</button>
          <button className="tab" aria-pressed={mobile} onClick={() => setMobile(true)}><Icon name="phone" size={15}/>手机</button>
        </div>
        <button className="icon-btn" aria-label="重新加载历史版本" onClick={() => { setLoading(true); setAttempt(n => n + 1); }}>
          <Icon name="refresh" size={16}/>
        </button>
      </div>
      <div className={"history-window" + (mobile ? " narrow" : "")}>
        {loading && <span className="spinner" aria-label="正在读取历史版本" role="status"/>}
        <iframe key={attempt} src={path} title={"历史版本 V" + number} sandbox="allow-scripts"
          referrerPolicy="no-referrer" onLoad={() => setLoading(false)}/>
      </div>
      <footer>
        <small><Icon name="eye" size={16}/>{web ? "可以独立体验此版本。关闭后本次操作会重置。" :
          "按 V" + number + " 的字段展示当前预览数据。仅供查看，不会改动草稿或线上应用。"}</small>
        <div className="chips">
          <button className="btn" onClick={history}>返回版本历史</button>
          {cite && <button className="btn" onClick={cite}>引用此版本</button>}
          <button className="btn btn-primary" onClick={close}>返回工作台</button>
        </div>
      </footer>
    </div>
  </StudioDialog>;
}
