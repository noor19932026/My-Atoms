import type { Metadata } from "next";
import "./globals.css";
import "./workspace.css";
import "./trials.css";
import "./community.css";

export const metadata: Metadata = {
  title: "Atoms Mini · 一句话生成可用的 Web 应用",
  description:
    "AI Agent 驱动的应用生成器：描述你的想法，自动产出可运行、可交互、数据可持久化的全栈小应用。",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
