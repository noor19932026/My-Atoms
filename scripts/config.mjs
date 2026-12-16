// Read the same files as Next before the CLI chooses its listening address.
import nextEnv from "@next/env";
import { spawn, spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";

const [mode, ...args] = process.argv.slice(2);
const dev = mode === "dev" || (mode === "check" && !args.includes("--production"));
const inherited = { ...process.env };
nextEnv.loadEnvConfig(process.cwd(), dev, { info() {}, error() { fail("环境配置文件读取失败"); } });

function fail(reason) {
  console.error(reason);
  process.exit(1);
}

const env = process.env;
const host = env.ATOMS_HOST?.trim();
const port = env.PORT?.trim();
if (port && (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535)) fail("PORT 必须是 1 到 65535 的整数");
if (host && !/^[a-z0-9:][a-z0-9.:-]*$/i.test(host)) fail("ATOMS_HOST 请填写主机名或 IP，不含协议和路径");

if (mode === "dev" || mode === "start") {
  const cli = [resolve("node_modules/next/dist/bin/next"), mode, ...args];
  if (port && !args.some(a => /^(-p|--port)(=|$)/.test(a))) cli.push("--port", port);
  if (host && !args.some(a => /^(-H|--hostname)(=|$)/.test(a))) cli.push("--hostname", host);
  // Let Next load its own environment for the server. Never put API keys in CLI arguments.
  const server = spawn(process.execPath, cli, { stdio: "inherit", env: inherited, windowsHide: true });
  let stopping = false;
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => {
    stopping = true;
    server.kill(signal);
  });
  server.on("error", () => fail("服务启动失败，请先执行 npm run setup 并检查 Node.js 版本。"));
  server.on("exit", code => { process.exitCode = stopping ? 0 : (code ?? 1); });
} else if (mode === "check" || mode === "model") {
  const { llmStatus, modelRoles } = await import("../src/lib/llm.ts");
  const status = llmStatus();
  if (mode === "model") {
    if (!status.enabled) fail(status.reason);
    console.log(status.model);
  } else {
    for (const name of ["ATOMS_CONCURRENCY", "ATOMS_REQUESTS_PER_MINUTE"]) {
      const v = env[name];
      if (v !== undefined && (!/^\d+$/.test(v) || !Number.isSafeInteger(Number(v)))) fail(name + " 应为非负整数");
    }
    if (env.ATOMS_BROWSER_CONCURRENCY !== undefined && !["1", "2"].includes(env.ATOMS_BROWSER_CONCURRENCY))
      fail("ATOMS_BROWSER_CONCURRENCY 仅支持 1 或 2");
    if (!["on-demand", "auto", "off"].includes(env.ATOMS_PROJECT_SERVICES || "on-demand"))
      fail("ATOMS_PROJECT_SERVICES 仅支持 on-demand、auto、off");
    if (env.ATOMS_PROJECT_SERVICE_LIMIT && !/^([1-9]|1[0-6])$/.test(env.ATOMS_PROJECT_SERVICE_LIMIT))
      fail("ATOMS_PROJECT_SERVICE_LIMIT 应为 1 到 16 的整数");
    const runner = env.ATOMS_TEST_RUNNER || "wasm";
    if (!["wasm", "docker", "off"].includes(runner)) fail("ATOMS_TEST_RUNNER 仅支持 wasm、docker、off");
    if (runner === "docker") {
      const image = env.ATOMS_TEST_IMAGE || "";
      if (!/^([a-z0-9][a-z0-9_.-]*\/)*[a-z0-9][a-z0-9_.-]*(?::[\w.-]+|@sha256:[a-f0-9]{64})$/.test(image))
        fail("Docker 模式需要设置带标签或摘要的 ATOMS_TEST_IMAGE。");
      const check = spawnSync("docker", ["image", "inspect", image], { stdio:"ignore", windowsHide:true, timeout:8000 });
      if (check.status !== 0) fail("无法访问本机 Docker 或预装的测试镜像。请检查守护进程和镜像，或改用 wasm。");
    }
    for (const name of ["ATOMS_DISABLE_COMPARE", "ATOMS_DISABLE_DIAGNOSTICS", "ATOMS_DISABLE_PROTECTION", "ATOMS_SHARED_DEMO"]) {
      if (env[name] !== undefined && !["0", "1"].includes(env[name])) fail(name + " 仅支持 0 或 1");
    }
    let directory = resolve(env.ATOMS_DATA_DIR || ".data");
    while (!existsSync(directory) && dirname(directory) !== directory) directory = dirname(directory);
    try {
      if (!statSync(directory).isDirectory()) fail("ATOMS_DATA_DIR 需要指向目录。");
      accessSync(directory, constants.W_OK);
    } catch {
      fail("ATOMS_DATA_DIR 或其父目录不可写。");
    }
    console.log("监听设置与数据目录检查通过。未启动服务，未访问模型。");
    function checkModel(label, model) {
      if (model.enabled) console.log(label, model.provider, model.model, "（未验证密钥有效性）");
      else if (model.incomplete && args.includes("--allow-incomplete"))
        console.warn(label, model.reason + "。请在 .env 或系统环境中补齐，AI 功能才可使用。");
      else fail(label + " " + model.reason + "。请核对 .env 与系统环境变量。");
    }
    if (env.ATOMS_LLM_DISABLED === "1") console.log("模型已手动关闭，仅可浏览已有项目。");
    else {
      checkModel("已选模型", status);
      for (const role of modelRoles) {
        const selected = env["LLM_" + role + "_PROVIDER"]?.trim() || env["LLM_" + role + "_MODEL"]?.trim();
        if (selected) checkModel(role, llmStatus(role));
        else if (role === "VISION") console.log("未指定视觉模型，视觉识别已关闭。");
      }
    }
    if (args.includes("--browser")) {
      const { browserEnvironment, pythonExecutable } = await import("../src/lib/qa/python.ts");
      const probe = spawnSync(pythonExecutable(), ["-X", "utf8", "-c", [
        "from playwright.sync_api import sync_playwright",
        "with sync_playwright() as api:",
        "    browser = api.chromium.launch(headless=True)",
        "    browser.close()",
      ].join("\n")], {
        env: browserEnvironment(),
        timeout: 30000, windowsHide: true, stdio: "ignore",
      });
      if (probe.status !== 0 || !existsSync("src/lib/qa/runner.py")) {
        fail("浏览器验收不可用。请检查 Python、Playwright、Chromium 和 src/lib/qa/runner.py。");
      }
      console.log("草稿验收依赖检查通过，已启动并关闭独立 Chromium。");
    }
  }
} else {
  fail("使用 npm run dev、npm start 或 npm run config:check。");
}
