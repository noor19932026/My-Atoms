"use client";

import { useState } from "react";
import { appPath } from "@/lib/app-path";
import type { InviteAccess } from "@/lib/invite";
import StudioDialog from "./StudioDialog";

export default function InviteControl({ access }: { access?: InviteAccess }) {
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!access || access === "open") return null;
  const editor = access === "editor";

  function close() {
    if (busy) return;
    setOpen(false);
    setError("");
    setCode("");
  }

  async function submit() {
    if (busy || (!editor && !code.trim())) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch(appPath("/api/invite"), {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(editor ? { action: "logout" } : { code: code.trim() }),
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        setCode("");
        window.location.reload();
        return;
      }
      setError(data.error || "验证失败，请重试。");
    } catch { setError("未能连接服务器，请稍后重试。"); }
    setBusy(false);
  }

  return <>
    <button type="button" className={"btn btn-sm invite-trigger" + (editor ? "" : " btn-primary")}
      onClick={() => setOpen(true)}>{editor ? "退出编辑" : "输入邀请码"}</button>
    {open && <StudioDialog title={editor ? "退出编辑" : "验证邀请码"} close={close}>
      <form className="invite-form" onSubmit={e => { e.preventDefault(); void submit(); }}>
        <p>{editor ? "此浏览器将回到只读模式。页面会刷新，请先保存未提交的输入。" :
          "验证后可在此浏览器创建和修改应用，有效期为 7 天。没有邀请码也可以查看项目、体验预览。"}</p>
        {!editor && <label>邀请码
          <input type="password" autoFocus autoComplete="off" maxLength={160} value={code}
            onChange={e => setCode(e.target.value)} placeholder="粘贴管理员提供的邀请码" disabled={busy}/>
        </label>}
        {error && <p role="alert">{error}</p>}
        <div><button type="button" className="btn" disabled={busy} onClick={close}>取消</button>
          <button type="submit" className="btn btn-primary" disabled={busy || (!editor && !code.trim())}>
            {busy ? "处理中…" : editor ? "确认退出" : "验证并开启编辑"}
          </button></div>
      </form>
    </StudioDialog>}
  </>;
}
