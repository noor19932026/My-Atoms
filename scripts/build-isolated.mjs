// A running Next server still references its original chunks. Build QA snapshots
// outside the checkout so neither next build nor next dev can invalidate them.
import { cp, mkdtemp, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";

const dir = await mkdtemp(join(tmpdir(), "atoms-build-"));
console.log("隔离构建目录", dir);
for (const entry of ["src", "public", "next.config.ts", "package.json", "package-lock.json", "postcss.config.mjs", "tsconfig.json"]) {
  if (existsSync(entry)) await cp(entry, join(dir, entry), { recursive: true });
}
for (const dep of ["node_modules", ".venv"]) {
  if (existsSync(dep)) await symlink(resolve(dep), join(dir, dep), process.platform === "win32" ? "junction" : "dir");
}
const result = spawnSync(process.execPath, [resolve("node_modules/next/dist/bin/next"), "build"], {
  cwd: dir, stdio: "inherit", windowsHide: true,
  env: { ...process.env, ATOMS_LLM_DISABLED: "1", ATOMS_DATA_DIR: join(dir, ".data-build") },
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
