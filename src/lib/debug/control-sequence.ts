import ts from "typescript";
import type { Action, Check } from "./types";

const pause = /^(?:暂停(?:.{0,8})?|pause(?: .{1,14})?)$/i;
const resume = /^(?:继续(?:.{0,8})?|恢复(?:.{0,8})?|resume(?: .{1,14})?)$/i;
const restart = /^(?:重开|重置|重新开始|再玩一次|restart|reset)$/i;

function buttons(source: string) {
  const file = ts.createSourceFile("src/App.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const labels: { text: string; handler: string; toggle: boolean; guarded: boolean }[] = [];
  function visit(node: ts.Node) {
    if (ts.isJsxElement(node) && node.openingElement.tagName.getText(file) === "button") {
      const click = node.openingElement.attributes.properties.find(p => ts.isJsxAttribute(p) && p.name.getText(file) === "onClick");
      const expr = click && ts.isJsxAttribute(click) && click.initializer && ts.isJsxExpression(click.initializer)
        ? click.initializer.expression : undefined;
      let parent: ts.Node | undefined = node.parent;
      let guarded = false;
      while (parent && !ts.isFunctionLike(parent)) {
        if (ts.isConditionalExpression(parent) ||
            ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) guarded = true;
        parent = parent.parent;
      }
      if (expr && ts.isIdentifier(expr)) for (const child of node.children) {
        if (ts.isJsxText(child) && child.text.trim()) {
          labels.push({ text: child.text.trim(), handler: expr.text, toggle: false, guarded });
        }
        if (ts.isJsxExpression(child) && child.expression && ts.isConditionalExpression(child.expression)) {
          const { whenTrue, whenFalse } = child.expression;
          if (ts.isStringLiteral(whenTrue) && ts.isStringLiteral(whenFalse) &&
              [whenTrue.text, whenFalse.text].some(t => pause.test(t)) &&
              [whenTrue.text, whenFalse.text].some(t => resume.test(t))) {
            for (const label of [whenTrue.text, whenFalse.text])
              labels.push({ text: label, handler: expr.text, toggle: true, guarded });
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return labels;
}

// 只有请求明确要求保留连续运动的暂停与重开、源码也有唯一匹配控件时，补齐可执行的回归。
export function completeMotionLifecycle(steps: Action[], checks: Check[], source: string, feedback: string) {
  const preserve = feedback.split(/[。！？\n]/).find(line => /保留|保持|不影响|preserve|keep/i.test(line) &&
    /暂停|pause/i.test(line) && /重开|重置|重新开始|restart|reset/i.test(line));
  if (!source || source.length > 100_000 || !preserve) return;
  const goals = checks.filter(c => c.role === "goal");
  const direction = goals.find(c => c.assert === "direction" && c.target === "@canvas");
  const motion = goals.find(c => c.assert === "motion" && c.target === "@canvas");
  if (!motion || !direction || steps[motion.after - 1]?.action !== "click" || motion.after >= direction.after ||
      goals.some(c => c.after > direction.after)) return;
  const guards = checks.filter(c => c.role === "regression" && c.assert !== "noError");
  // 已有其他要求时交给模型生成完整计划，宿主不替换无关回归。
  if (guards.some(c => !/暂停|继续|恢复|停止|重开|重置|重新开始|pause|resume|restart|reset/i
    .test(c.title + " " + (steps[c.after - 1]?.target ?? "")))) return;
  const controls = buttons(source);
  const pauses = controls.filter(c => c.toggle && pause.test(c.text));
  if (pauses.length !== 1) return;
  const control = pauses[0];
  const overlays = controls.filter(c => c.handler === control.handler && !c.toggle && c.guarded && resume.test(c.text));
  const resumes = overlays.length ? overlays : controls.filter(c => c.handler === control.handler && c.toggle && resume.test(c.text));
  const resets = controls.filter(c => !c.guarded && !c.toggle && restart.test(c.text));
  const mentioned = resets.filter(c => feedback.includes(c.text));
  const resetsForRequest = mentioned.length ? mentioned : resets;
  if (resumes.length !== 1 || resetsForRequest.length !== 1 || goals.length > 2 || direction.after > 5) return;
  const begin = motion.after - 1;
  const name = "initial_scene";
  if (steps.some(s => s.as === name || s.as === "paused_scene") ||
      checks.some(c => ["lifecycle_pause", "lifecycle_resume", "lifecycle_restart"].includes(c.id))) return;
  steps.splice(direction.after);
  steps.splice(begin, 0, { action: "observe", target: "@canvas", as: name });
  for (const c of goals) if (c.after > begin) c.after++;
  steps.push({ action: "click", target: control.text }, { action: "observe", target: "@canvas", as: "paused_scene" },
    { action: "wait", ms: 650 }, { action: "click", target: resumes[0].text },
    { action: "click", target: resetsForRequest[0].text });
  const regression = { target: "@canvas", role: "regression" as const, required: true };
  const end = steps.length;
  checks.splice(0, checks.length, ...goals,
    { ...regression, id: "lifecycle_pause", assert: "stable", title: "暂停后位置稳定", after: end - 2, from: "paused_scene" },
    { ...regression, id: "lifecycle_resume", assert: "motion", title: "继续后重新运动", after: end - 1 },
    { ...regression, id: "lifecycle_restart", assert: "restarted", title: "重开后回到初始位置并重新运行", after: end, from: name });
}

// 对源码已证明为同一切换控件的暂停和继续，补齐可重放的先后条件。
export function completeControlSequence(steps: Action[], checks: Check[], source: string) {
  if (!source || source.length > 100_000) return;
  const controls = buttons(source);
  for (let i = 1; i < steps.length; i++) {
    const current = steps[i];
    if (current.action !== "click" || !current.target || !resume.test(current.target)) continue;
    const candidates = new Set(controls.filter(b => b.text === current.target).map(b => b.handler));
    if (candidates.size !== 1) continue;
    const [handler] = candidates;
    const linked = controls.filter(b => b.handler === handler && b.toggle && pause.test(b.text));
    if (linked.length !== 1) continue;
    const prior = steps.slice(0, i).reverse().find(s => s.action === "click" && s.target &&
      controls.some(b => b.handler === handler && b.text === s.target && (pause.test(b.text) || resume.test(b.text))));
    if (prior?.target && pause.test(prior.target)) continue;
    steps.splice(i, 0, { action: "click", target: linked[0].text });
    for (const check of checks) if (check.after > i) check.after++;
    i++;
  }
}
