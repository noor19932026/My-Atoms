import Visit from "@/components/Visit";
import type { Metadata } from "next";
import "./globals.css";
import "./workspace.css";
import "./community.css";
import "./protection.css";
import "./design.css";

export const metadata: Metadata = {
  title: "Atoms Mini · 一句话生成可用的 Web 应用",
  description:
    "描述需求，与 AI 讨论方案，生成可交互的 Web 应用并持续迭代。",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN">
      <body>{(process.env.ATOMS_ADMIN_KEY?.trim().length ?? 0)>=32 && <Visit/>}{children}</body>
    </html>
  );
}
