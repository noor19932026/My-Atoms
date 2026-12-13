import type { NextConfig } from "next";

const basePath = process.env.NEXT_PUBLIC_ATOMS_BASE_PATH || "";
if (basePath && !/^(?:\/[a-zA-Z0-9_-]+)+$/.test(basePath)) {
  throw new Error("NEXT_PUBLIC_ATOMS_BASE_PATH 必须是无尾斜杠的站内路径，例如 /atoms-mini");
}

const nextConfig: NextConfig = {
  basePath,
  // 构建和源码检查使用服务端安装的工具链。
  serverExternalPackages: ["esbuild", "typescript"],
  devIndicators: false,
  experimental: {
    // 生成物可能较大，放宽 Route 的 body 限制
    serverActions: { bodySizeLimit: "8mb" },
  },
};

export default nextConfig;
