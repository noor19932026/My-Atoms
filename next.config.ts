import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // esbuild 是原生二进制，必须留在 Node 侧，不能被打包
  serverExternalPackages: ["esbuild"],
  devIndicators: false,
  experimental: {
    // 生成物可能较大，放宽 Route 的 body 限制
    serverActions: { bodySizeLimit: "8mb" },
  },
};

export default nextConfig;
