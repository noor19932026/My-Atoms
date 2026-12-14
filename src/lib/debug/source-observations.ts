import ts from "typescript";
import { clean } from "../context/policy";
import type { DebugEvidence } from "./types";

function scan(node: ts.Node, visit: (node: ts.Node) => void, nested = true) {
  visit(node);
  ts.forEachChild(node, child => {
    if (nested || !ts.isFunctionLike(child)) scan(child, visit, nested);
  });
}

function directCall(node: ts.Node, name: string): node is ts.CallExpression {
  return ts.isCallExpression(node) &&
    (ts.isIdentifier(node.expression) && node.expression.text === name ||
      ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === name &&
        ts.isIdentifier(node.expression.expression) && ["React", "window"].includes(node.expression.expression.text));
}

function elapsedGuard(fn: ts.ArrowFunction | ts.FunctionExpression, checker: ts.TypeChecker, tree: ts.SourceFile,
  emit: (code: string, node: ts.Node, summary: string) => void) {
  if (!ts.isBlock(fn.body)) return;
  const parameters = new Set(fn.parameters.map(p => checker.getSymbolAtLocation(p.name)));
  for (const [at, statement] of fn.body.statements.entries()) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const item of statement.declarationList.declarations) {
      const delta = item.initializer;
      if (!ts.isIdentifier(item.name) || !delta || !ts.isBinaryExpression(delta) ||
          delta.operatorToken.kind !== ts.SyntaxKind.MinusToken ||
          !ts.isIdentifier(delta.left) || !parameters.has(checker.getSymbolAtLocation(delta.left)) ||
          !ts.isPropertyAccessExpression(delta.right) || delta.right.name.text !== "current") continue;
      const elapsed = checker.getSymbolAtLocation(item.name);
      let reads = 0;
      scan(fn.body, part => {
        if (part !== item.name && ts.isIdentifier(part) && checker.getSymbolAtLocation(part) === elapsed) reads++;
      }, false);
      if (elapsed && !reads) emit("frame.unused-elapsed", item,
        "回调计算了经过时间 " + item.name.text + "，但后续没有读取该值。核对是否错误地逐帧推进状态。");
      const rows = fn.body.statements.slice(at + 1, at + 9);
      const clock = delta.right.getText(tree), time = delta.left.getText(tree);
      const resetAt = rows.findIndex(row => ts.isExpressionStatement(row) && ts.isBinaryExpression(row.expression) &&
        row.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        row.expression.left.getText(tree) === clock && row.expression.right.getText(tree) === time);
      const guard = rows.findIndex(row => ts.isIfStatement(row) && ts.isBinaryExpression(row.expression) &&
        [ts.SyntaxKind.LessThanToken, ts.SyntaxKind.LessThanEqualsToken].includes(row.expression.operatorToken.kind) &&
        ts.isIdentifier(row.expression.left) && checker.getSymbolAtLocation(row.expression.left) === elapsed &&
        (ts.isReturnStatement(row.thenStatement) || ts.isBlock(row.thenStatement) &&
          row.thenStatement.statements.some(ts.isReturnStatement)));
      if (resetAt >= 0 && guard > resetAt)
        emit("frame.premature-clock-reset", rows[resetAt], "先更新了 " + clock + "，随后才判断经过时间并提前返回。连续帧会抹去累计时间，应在到达更新间隔后才更新时间基准。");
    }
  }
}

export function sourceObservations(files: Record<string, string>, runtime: DebugEvidence[]): DebugEvidence[] {
  const file = "src/App.tsx";
  const body = files[file];
  if (!body || body.length > 100_000 || !runtime.some(item => item.source === "browser")) return [];
  const tree = ts.createSourceFile(file, body, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const program = ts.createProgram([file], { noLib: true, noResolve: true, noEmit: true, types: [] }, {
    getSourceFile: path => path === file ? tree : undefined, fileExists: path => path === file,
    readFile: () => undefined, getDefaultLibFileName: () => "", writeFile() {},
    getCurrentDirectory: () => "", getDirectories: () => [], getCanonicalFileName: path => path,
    useCaseSensitiveFileNames: () => true, getNewLine: () => "\n",
  });
  const checker = program.getTypeChecker();
  const output: DebugEvidence[] = [];
  const state = new Set<ts.Symbol>();
  const frames = new Set<ts.Symbol>();
  const frameObserved = runtime.some(item => item.code === "frame");
  const drawObserved = runtime.some(item => item.code === "draw" && item.step === 0) &&
    !runtime.some(item => item.code === "draw" && !!item.step);
  const emit = (code: string, node: ts.Node, summary: string) => {
    if (output.length >= 5) return;
    const at = tree.getLineAndCharacterOfPosition(node.getStart(tree));
    output.push({ id: "static_" + output.length, source: "source", code, summary: clean(summary),
      location: { file, line: at.line + 1, column: at.character + 1 } });
  };
  scan(tree, node => {
    if (ts.isVariableDeclaration(node) && node.initializer && directCall(node.initializer, "useState") &&
        ts.isArrayBindingPattern(node.name) && node.name.elements.length && ts.isBindingElement(node.name.elements[0])) {
      const symbol = checker.getSymbolAtLocation(node.name.elements[0].name);
      if (symbol) state.add(symbol);
    }
    if (frameObserved && directCall(node, "requestAnimationFrame") && node.arguments.length &&
        ts.isIdentifier(node.arguments[0])) {
      const symbol = checker.getSymbolAtLocation(node.arguments[0]);
      if (symbol) frames.add(symbol);
    }
  });
  scan(tree, node => {
    if (directCall(node, "useCallback") && node.arguments.length === 2) {
      const [fn, deps] = node.arguments;
      if ((!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn)) || !ts.isBlock(fn.body) ||
          !ts.isArrayLiteralExpression(deps) || deps.elements.some(ts.isSpreadElement)) return;
      if (frameObserved) elapsedGuard(fn, checker, tree, emit);
      const uses = new Set<ts.Symbol>();
      scan(deps, expression => {
        if (ts.isIdentifier(expression)) {
          const symbol = checker.getSymbolAtLocation(expression);
          if (symbol) uses.add(symbol);
        }
      });
      for (const statement of fn.body.statements.slice(0, 4)) {
        if (!ts.isIfStatement(statement) || (!ts.isReturnStatement(statement.thenStatement) &&
            !(ts.isBlock(statement.thenStatement) && statement.thenStatement.statements.some(ts.isReturnStatement)))) continue;
        scan(statement.expression, expr => {
          if (!ts.isIdentifier(expr)) return;
          const bound = checker.getSymbolAtLocation(expr);
          if (bound && state.has(bound) && !uses.has(bound) &&
              !output.some(row => row.code === "callback.state-dependency" && row.summary.includes(expr.text))) {
            emit("callback.state-dependency", statement, "回调提前返回的条件读取状态 " + expr.text + "，依赖列表未引用该状态。");
          }
        }, false);
      }
      if (ts.isVariableDeclaration(node.parent) && ts.isIdentifier(node.parent.name)) {
        const symbol = checker.getSymbolAtLocation(node.parent.name);
        if (symbol && frames.has(symbol)) {
          let schedules = false;
          scan(fn.body, n => { if (directCall(n, "requestAnimationFrame")) schedules = true; });
          if (!schedules) emit("frame.no-direct-reschedule", node, "被传入动画帧 API 的回调体没有直接安排后续动画帧。");
        }
      }
    }
    if (drawObserved && directCall(node, "useEffect") && node.arguments.length === 2) {
      const [fn, deps] = node.arguments;
      if ((!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn)) ||
          !ts.isArrayLiteralExpression(deps) || deps.elements.length) return;
      let draw = false;
      scan(fn.body, n => {
        if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) &&
            ["clearRect", "fillRect", "drawImage", "putImageData", "drawArrays"].includes(n.expression.name.text)) draw = true;
      }, false);
      if (draw) emit("draw.mount-effect", node, "此处绘制调用位于空依赖的初始化 effect 中。");
    }
  });
  return output;
}
