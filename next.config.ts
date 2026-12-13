import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // 构建和源码检查使用服务端安装的工具链。
  serverExternalPackages: ["esbuild", "typescript"],
  devIndicators: false,
  experimental: {
    // 生成物可能较大，放宽 Route 的 body 限制
    serverActions: { bodySizeLimit: "8mb" },
  },
};

export default nextConfig;
