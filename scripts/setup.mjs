// This entry point must run in a clean checkout, before node_modules exists.
import { spawnSync } from "node:child_process";
import { constants, copyFileSync, existsSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";

process.chdir(fileURLToPath(new URL("../", import.meta.url)));
const inherited = { ...process.env };
const env = { ...inherited };
for (const name of Object.keys(env)) {
  if (name.endsWith("_API_KEY") || name.startsWith("ATOMS_SSH_")) delete env[name];
}

function fail(reason) {
  console.error("安装未完成。" + reason);
  process.exit(1);
}

function run(command, args, hint, options = {}) {
  const result = spawnSync(command, args, { env, stdio: "inherit", windowsHide: true, ...options });
  if (result.error || result.status !== 0) fail(hint);
}

function pythonVersion(command, args) {
  const script = "import sys; print(sys.version.split()[0]); sys.exit(sys.version_info < (3, 10))";
  const probe = spawnSync(command, [...args, "-c", script],
    { env, encoding: "utf8", windowsHide: true, timeout: 10000 });
  if (probe.status === 0) return probe.stdout.trim();
}

console.log("1/5 检查 Node.js、npm 和 Python");
if (Number(process.versions.node.split(".")[0]) < 24) fail("请先安装 Node.js 24 和 npm。");
if (!process.env.npm_execpath) fail("请在项目根目录执行 npm run setup。");
const { virtualPython } = await import("../src/lib/qa/python.ts");
const reuse = existsSync(".venv");
if (reuse && (!existsSync(".venv/pyvenv.cfg") || !existsSync(virtualPython))) {
  fail("已有 .venv 不是可用的虚拟环境。请先检查并移开该目录，脚本不会删除它。");
}
const candidates = reuse ? [[virtualPython]] : process.platform === "win32"
  ? [["py", "-3"], ["python"], ["python3"]] : [["python3"], ["python"]];
let python;
for (const [command, ...args] of candidates) {
  const version = pythonVersion(command, args);
  if (version) {
    python = { command, args };
    console.log("Node.js", process.versions.node, "· Python", version);
    break;
  }
}
if (!python) fail(reuse ? "已有 .venv 不可用，请检查解释器和 Python 版本。" : "请安装 Python 3.10 或更高版本，并确保终端能找到它。");

console.log("2/5 按 package-lock.json 安装 Node.js 依赖");
run(process.execPath, [process.env.npm_execpath, "ci", "--include=dev", "--no-audit", "--no-fund"],
  "请检查 npm 网络、锁文件或文件占用，停止本目录正在运行的服务后重试。");

console.log("3/5 准备 .env 和项目 Python 虚拟环境");
try {
  copyFileSync(".env.example", ".env", constants.COPYFILE_EXCL);
  console.log("已创建 .env，未写入任何真实密钥。");
} catch (error) {
  if (error.code !== "EEXIST" || !statSync(".env").isFile()) fail("请检查 .env.example 和项目目录的写权限。");
  console.log("已保留原有 .env。");
}
if (!reuse) {
  run(python.command, [...python.args, "-m", "venv", ".venv"],
    "请检查 Python 的 venv 和 ensurepip 组件。Debian 或 Ubuntu 可安装 python3-venv。");
}
run(virtualPython, ["-c",
  "import sys, pathlib; sys.exit(sys.prefix == sys.base_prefix or pathlib.Path(sys.prefix).resolve() != pathlib.Path('.venv').resolve())"],
  "解释器不属于本项目的 .venv，已停止以免修改系统环境。");
run(virtualPython, ["-m", "pip", "--disable-pip-version-check", "--require-virtualenv", "install", "-r", "requirements.txt"],
  "请检查 Python 软件源和 requirements.txt。");

console.log("4/5 安装或复用 Playwright Chromium");
const { default: nextEnv } = await import("@next/env");
nextEnv.loadEnvConfig(process.cwd(), true, { info() {}, error() { fail("请检查环境配置文件。"); } });
const cache = process.env.PLAYWRIGHT_BROWSERS_PATH;
if (cache) env.PLAYWRIGHT_BROWSERS_PATH = cache;
env.PLAYWRIGHT_SKIP_BROWSER_GC = "1";
run(virtualPython, ["-m", "playwright", "install", "chromium"],
  "请检查浏览器下载网络及缓存目录权限。Linux 还可能需要 Chromium 系统依赖。");

console.log("5/5 检查本地配置并启动一次无头浏览器");
run(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "scripts/config.mjs",
  "check", "--browser", "--allow-incomplete"], "请根据上方提示修正环境后重新运行 npm run setup。",
  { env: inherited });
console.log("依赖已就绪。配置模型后运行 npm run config:check，再执行 npm run dev。");
