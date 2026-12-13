"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

const EXAMPLES = [
  ["健身房预约", "做一个健身房预约系统，包含预约记录和会员管理"],
  ["客户跟进", "帮我做一个客户跟进 CRM，记录线索和成交金额"],
  ["课程管理", "做一个学习课程管理后台，管理课程和学员"],
  ["日常记账", "做一个记账应用，记录每天的收入和支出"],
];

export default function NewProject() {
  const router = useRouter();
  const [prompt, setPrompt] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function create(text: string) {
    const value = text.trim();
    if (value.length < 2 || loading) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ prompt: value }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "创建失败");
      router.push(`/w/${data.project.slug}`);
    } catch (e) {
      setError((e as Error).message);
      setLoading(false);
    }
  }

  return (
    <div>
      <div className="composer-box">
        <textarea
          value={prompt}
          maxLength={4000}
          aria-label="应用需求"
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="描述你想做的应用，例如：做一个健身房预约系统，包含课程预约和会员管理…"
          onKeyDown={(e) => {
            if (!e.nativeEvent.isComposing && e.key === "Enter" && (e.metaKey || e.ctrlKey)) void create(prompt);
          }}
        />
        <div className="composer-foot">
          <span className="muted">⌘ / Ctrl + Enter</span>
          <button
            className="btn btn-primary"
            onClick={() => void create(prompt)}
            disabled={loading || prompt.trim().length < 2}
          >
            {loading ? <span className="spinner" /> : null}
            {loading ? "正在创建…" : "开始生成 →"}
          </button>
        </div>
      </div>

      {error ? (
        <div style={{ color: "var(--red)", fontSize: 12.5, marginTop: 10, textAlign: "center" }}>
          {error}
        </div>
      ) : null}

      <div className="chips examples">
        {EXAMPLES.map(([name, text]) => (
          <button key={name} className="chip" type="button" disabled={loading}
            onClick={() => setPrompt(text)}>{name}</button>
        ))}
      </div>
    </div>
  );
}
