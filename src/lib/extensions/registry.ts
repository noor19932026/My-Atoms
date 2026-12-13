import type { Binding, Capability, Check, CheckStage, EventType, Observer, Operation, Requirement, Tool } from "./contracts";

const stages: readonly CheckStage[] = [
  "afterPlan", "beforeBuild", "afterBuild", "beforeCommit", "beforeRestore", "beforePublish",
];
const operations: readonly Operation[] = ["create", "iterate", "restore", "publish"];
const events: readonly EventType[] = [
  "afterCommit", "afterPublish", "onRuntimeError", "onRunFailure", "onPlanningFallback",
];
const permitted: Record<Binding["extension"]["kind"], readonly Capability[]> = {
  check: ["changes", "candidate", "rules", "verification"],
  tool: ["snapshots", "diagnostic"],
  observer: ["event"],
};

function validName(value: string) {
  return typeof value === "string" && /^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/.test(value);
}

function list<T>(values: readonly T[], domain: readonly T[], label: string, allowEmpty = false) {
  if (!Array.isArray(values) || (!values.length && !allowEmpty) ||
      new Set(values).size !== values.length || values.some(v => !domain.includes(v))) {
    throw new Error("无效或重复的 " + label);
  }
  return Object.freeze([...values]);
}

type Registered<T extends Check | Tool | Observer> = Readonly<{
  extension: Readonly<T>;
  timeoutMs: number;
  order: number;
}>;
export type RegisteredCheck = Registered<Check> & {
  readonly operations: readonly Operation[];
  readonly validatePass: NonNullable<Binding["validatePass"]>;
};

/** 服务初始化时装配一次。只接受代码内显式传入的实现，不解析模块路径。 */
export function createRegistry(bindings: readonly Binding[], required: readonly Requirement[]) {
  const ids = new Set<string>();
  const commands = new Set<string>();
  const checks: RegisteredCheck[] = [];
  const tools = new Map<string, Registered<Tool>>();
  const observers: Registered<Observer>[] = [];
  for (const binding of bindings) {
    const { extension, timeoutMs = 2000, order = 0, enabled = true } = binding;
    const { kind, id } = extension;
    if (!validName(id) || ids.has(id)) throw new Error("无效或重复的模块 ID: " + id);
    ids.add(id);
    if (extension.apiVersion !== 1) throw new Error("不支持的接口版本: " + id);
    if (!Object.hasOwn(permitted, kind)) throw new Error("未知的扩展类型: " + id);
    if (!Number.isSafeInteger(order) || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000 ||
        typeof enabled !== "boolean") throw new Error("无效的执行配置: " + id);
    const grants = list(binding.grants, permitted[kind], "grants", true);
    const capabilities = list(extension.capabilities, grants, "capabilities", true);
    const base = { id, apiVersion: 1 as const, capabilities };
    if (kind === "check") {
      const hooks = list(extension.stages, stages, "stages");
      const scope = list(binding.operations ?? operations, operations, "operations");
      if (typeof extension.check !== "function" || typeof binding.validatePass !== "function") {
        throw new Error("缺少检查或宿主证据校验: " + id);
      }
      const definition = Object.freeze({ ...base, kind, stages: hooks, check: extension.check });
      if (enabled) checks.push(Object.freeze({
        extension: definition, timeoutMs, order, operations: scope, validatePass: binding.validatePass,
      }));
    } else if (kind === "tool") {
      const { command, resultKind, execute } = extension;
      if (!validName(command) || commands.has(command)) throw new Error("无效或重复的工具命令: " + command);
      commands.add(command);
      if (typeof execute !== "function" || !["comparison", "guidance"].includes(resultKind)) {
        throw new Error("无效的工具契约: " + id);
      }
      const definition = Object.freeze({ ...base, kind, command, resultKind, execute });
      if (enabled) tools.set(command, Object.freeze({ extension: definition, timeoutMs, order }));
    } else {
      const types = list(extension.events, events, "events");
      if (typeof extension.handle !== "function" || !capabilities.includes("event")) {
        throw new Error("缺少事件处理或事件授权: " + id);
      }
      const definition = Object.freeze({ ...base, kind, events: types, handle: extension.handle });
      if (enabled) observers.push(Object.freeze({ extension: definition, timeoutMs, order }));
    }
  }

  // 必检清单不能从已启用的模块反推。关闭或漏装必检模块后，相关请求必须失败。
  const policy = new Map<string, readonly string[]>();
  for (const rule of required) {
    const key = rule.operation + "/" + rule.stage;
    if (!operations.includes(rule.operation) || !stages.includes(rule.stage) || policy.has(key) ||
        !Array.isArray(rule.ids) || !rule.ids.length || !rule.ids.every(validName) ||
        new Set(rule.ids).size !== rule.ids.length) throw new Error("无效或重复的必检清单: " + key);
    policy.set(key, Object.freeze([...rule.ids]));
  }
  function sort(a: Registered<Check | Observer>, b: Registered<Check | Observer>) {
    return a.order - b.order || (a.extension.id < b.extension.id ? -1 : a.extension.id > b.extension.id ? 1 : 0);
  }
  checks.sort(sort);
  observers.sort(sort);
  return Object.freeze({
    commands: Object.freeze([...tools.keys()].sort()),
    tool: (command: string) => tools.get(command),
    observers: (type: EventType) => observers.filter(b => b.extension.events.includes(type)),
    plan(operation: Operation, stage: CheckStage) {
      if (!operations.includes(operation) || !stages.includes(stage)) throw new Error("未知操作或阶段");
      const steps = checks.filter(b => b.operations.includes(operation) && b.extension.stages.includes(stage));
      const needed = policy.get(operation + "/" + stage) ?? [];
      const missing = needed.filter(id => !steps.some(b => b.extension.id === id));
      return { steps, missing };
    },
  });
}

export type Registry = ReturnType<typeof createRegistry>;
