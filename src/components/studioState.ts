import type { Project } from "@/lib/types";

export function projectTitle({ name, spec, prompt }: Project) {
  // Generated projects start with a truncated prompt. Remix has its own public title.
  return prompt.startsWith(name) ? spec?.appName || name : name;
}

// Only store project identifiers for the local view. The server controls project visibility.
export function readIds(key: string): string[] {
  try {
    const ids = JSON.parse(localStorage.getItem("studio." + key) || "[]");
    return Array.isArray(ids) ? ids.filter(id => typeof id === "string") : [];
  } catch { return []; }
}

export function saveIds(key: string, ids: string[]) {
  try { localStorage.setItem("studio." + key, JSON.stringify(ids)); } catch { /* Session-only view. */ }
}

export function rememberProject(id: string) {
  saveIds("recent", [id, ...readIds("recent").filter(entry => entry !== id)].slice(0, 12));
}

export function saveDraft(value: string) {
  try { sessionStorage.setItem("studio.draft", value); } catch { /* Storage may be disabled. */ }
}

export function loadDraft() {
  try { return sessionStorage.getItem("studio.draft") || ""; } catch { return ""; }
}
