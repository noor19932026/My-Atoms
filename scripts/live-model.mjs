import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// Read the same production profile as the isolated service without loading keys into the test process.
export function expectedModel() {
  return execFileSync(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "scripts/config.mjs", "model"], {
    cwd: fileURLToPath(new URL("../", import.meta.url)), encoding: "utf8", windowsHide: true,
  }).trim();
}
