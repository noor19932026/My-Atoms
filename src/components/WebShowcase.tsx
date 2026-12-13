import type { CSSProperties } from "react";
import type { Run } from "@/lib/types";
import type { WebKind } from "@/lib/web/types";

export const webLabels = { game: "H5 游戏", site: "网站", tool: "Web 工具", general: "Web 应用" };

export function webOrigin(task?: Pick<Run, "mode" | "source" | "model">) {
  if (task?.mode === "restore") return "历史快照";
  if (task?.source === "snapshot") return "社区快照";
  if (task?.source === "llm") return "AI 生成 · " + task.model;
  if (task?.source === "rules") return "历史本地版本";
  return "已保存版本";
}

export function WebArtwork({ title, kind, accent }: { title: string; kind: WebKind; accent: string }) {
  return <div className="project-art web-project-art" style={{ "--web-color": accent } as CSSProperties} aria-hidden="true">
    <small>{webLabels[kind]}</small>
    <strong>{title}</strong>
  </div>;
}
