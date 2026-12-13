import { useEffect, useState } from "react";
import { Icon } from "../StudioIcons";

export default function CopyLink({ path, label, compact }: { path: string; label: string; compact?: boolean }) {
  const [copied, setCopied] = useState(false);
  const [manual, setManual] = useState("");
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2200);
    return () => clearTimeout(timer);
  }, [copied]);

  async function copy() {
    const url = new URL(path, window.location.origin).href;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      setManual(url);
    }
  }
  return <>
    <button type="button" className={compact ? "icon-btn" : "btn btn-sm"} onClick={() => void copy()}
      aria-label={copied ? "已复制" : label} title={copied ? "已复制" : label}>
      <Icon name={copied ? "check" : "copy"} size={compact ? 17 : 14}/>{!compact && (copied ? "已复制" : label)}
    </button>
    {manual && <input className="manual-copy" aria-label="请手动复制链接" readOnly value={manual}
      autoFocus onFocus={e => e.target.select()} onClick={e => e.currentTarget.select()}/>}
  </>;
}
