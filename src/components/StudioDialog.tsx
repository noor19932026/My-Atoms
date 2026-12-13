"use client";

import { useEffect, useRef } from "react";
import type { ReactNode } from "react";
import { Icon } from "./StudioIcons";

export default function StudioDialog({ title, children, close, side = false }: {
  title: string; children: ReactNode; close: () => void; side?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return <dialog ref={ref} className={"studio-dialog" + (side ? " drawer" : "")} aria-label={title}
    onKeyDown={e => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); } }}
    onCancel={e => { e.preventDefault(); close(); }} onClick={e => { if (e.target === e.currentTarget) close(); }}>
    <div className="dialog-inner">
      <header><h2>{title}</h2><button className="icon-btn" aria-label="关闭" onClick={close}><Icon name="close"/></button></header>
      {children}
    </div>
  </dialog>;
}
