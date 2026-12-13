// Next Link 和 router 自动处理前缀。原生 URL、接口和历史发布记录在使用时转换。
export const basePath = process.env.NEXT_PUBLIC_ATOMS_BASE_PATH || "";

export function appPath(path: string): string {
  if (!basePath || path === basePath || path.startsWith(basePath + "/")) return path;
  return basePath + path;
}
