import { existsSync } from "node:fs";
import path from "node:path";

// Use the project interpreter directly, even when no terminal has activated the environment.
export const virtualPython = path.resolve(".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");

export function pythonExecutable() {
  if (existsSync(".venv")) return virtualPython;
  return process.platform === "win32" ? "python" : "python3";
}

// The probe and the acceptance service must launch Chromium with the same environment.
export function browserEnvironment() {
  const env: NodeJS.ProcessEnv = { NODE_ENV: process.env.NODE_ENV };
  for (const key of ["PATH", "HOME", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "SYSTEMROOT",
    "TEMP", "TMP", "TMPDIR", "PLAYWRIGHT_BROWSERS_PATH", "XDG_CACHE_HOME", "LANG"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}
