export type WebKind = "game" | "site" | "tool" | "general";
export type WebContent = {
  kind: WebKind;
  title: string;
  accent: string;
  summary: string;
  tsx: string;
  css: string;
};
