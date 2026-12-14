import ts from "typescript";

const canvasMethods = new Set(["getContext", "clearRect", "fillRect", "strokeRect", "beginPath", "closePath",
  "moveTo", "lineTo", "roundRect", "arc", "arcTo", "rect", "fill", "stroke", "fillText", "strokeText", "drawImage",
  "save", "restore", "translate", "rotate", "scale", "forEach"]);

function scan(node: ts.Node, visit: (n: ts.Node) => void) {
  visit(node);
  ts.forEachChild(node, child => scan(child, visit));
}

function callback(node: ts.Node | undefined, hook: string) {
  if (!node || !ts.isCallExpression(node) || !ts.isIdentifier(node.expression) || node.expression.text !== hook) return;
  const fn = node.arguments[0];
  if (fn && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && ts.isBlock(fn.body)) return fn.body;
}

function namedCallbacks(scope: ts.Block) {
  return scope.statements.flatMap(row => ts.isVariableStatement(row)
    ? row.declarationList.declarations.flatMap(decl => {
      const body = callback(decl.initializer, "useCallback");
      return body && ts.isIdentifier(decl.name) ? [{ node: decl, name: decl.name.text, body }] : [];
    }) : []);
}

function drawing(body: ts.Block) {
  let context = false, paints = false, pure = true;
  const bindings = new Set<string>();
  scan(body, n => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer &&
        ts.isCallExpression(n.initializer) && ts.isPropertyAccessExpression(n.initializer.expression) &&
        n.initializer.expression.name.text === "getContext" && n.initializer.arguments[0] &&
        ts.isStringLiteral(n.initializer.arguments[0]) && n.initializer.arguments[0].text === "2d") bindings.add(n.name.text);
  });
  scan(body, n => {
    if (ts.isBinaryExpression(n) && n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        n.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
      pure &&= ts.isPropertyAccessExpression(n.left) && ts.isIdentifier(n.left.expression) && bindings.has(n.left.expression.text);
    }
    if ((ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) &&
        (n.operator === ts.SyntaxKind.PlusPlusToken || n.operator === ts.SyntaxKind.MinusMinusToken) ||
        ts.isDeleteExpression(n)) pure = false;
    if (!ts.isCallExpression(n)) return;
    const method = ts.isPropertyAccessExpression(n.expression) ? n.expression.name.text : "";
    context ||= method === "getContext" && !!n.arguments[0] && ts.isStringLiteral(n.arguments[0]) && n.arguments[0].text === "2d";
    paints ||= ["clearRect", "fillRect", "fill", "stroke", "drawImage"].includes(method);
    const math = ts.isPropertyAccessExpression(n.expression) && ts.isIdentifier(n.expression.expression) &&
      n.expression.expression.text === "Math" && !["random"].includes(method);
    pure &&= canvasMethods.has(method) || math;
  });
  return context && paints && pure;
}

function callTo(node: ts.Node, name: string) {
  return ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === name;
}

export function normalizeFrameContinuity(source: string, restoreFirstPaint = false) {
  if (source.length > 100_000) return { source, fixes: 0 };
  const tree = ts.createSourceFile("src/App.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const edits: { start: number; end: number; text: string }[] = [];
  const newline = source.includes("\r\n") ? "\r\n" : "\n";
  const indentAt = (pos: number) => /^\s*/.exec(source.slice(source.lastIndexOf("\n", pos - 1) + 1, pos))?.[0] ?? "";
  scan(tree, node => {
    if (!ts.isBlock(node) || !ts.isFunctionLike(node.parent)) return;
    const callbacks = namedCallbacks(node);
    const renderers = callbacks.filter(row => {
      const decl = row.node.initializer;
      const fn = decl && ts.isCallExpression(decl) ? decl.arguments[0] : undefined;
      return fn && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && !fn.parameters.length && drawing(row.body);
    });
    const effects = node.statements.flatMap(row => {
      const body = ts.isExpressionStatement(row) ? callback(row.expression, "useEffect") : undefined;
      return body ? [body] : [];
    });
    const renderer = renderers.length === 1 ? renderers[0] : undefined;
    const repaint = renderer ? effects.flatMap(effect => {
      if (effect.statements.length !== 1) return [];
      const stmt = effect.statements[0];
      const branch = ts.isIfStatement(stmt) && !stmt.elseStatement && ts.isBlock(stmt.thenStatement) &&
        stmt.thenStatement.statements.length === 1 ? stmt.thenStatement.statements[0] : stmt;
      return ts.isExpressionStatement(branch) && callTo(branch.expression, renderer.name) &&
        ts.isCallExpression(branch.expression) && !branch.expression.arguments.length ? [{ stmt, branch }] : [];
    }) : [];
    if (renderer && effects.length && restoreFirstPaint && repaint.every(({ stmt, branch }) => stmt !== branch)) {
      if (repaint.length) {
        const { stmt, branch } = repaint[0];
        edits.push({ start: stmt.getStart(tree), end: stmt.end, text: branch.getText(tree) });
      } else {
        let existing = false;
        for (const effect of effects) scan(effect, n => { if (callTo(n, renderer.name)) existing = true; });
        if (!existing && ts.isVariableStatement(renderer.node.parent.parent)) {
          const decl = renderer.node.parent.parent;
          const indent = indentAt(decl.getStart(tree));
          // 原版在交互前绘制且候选删掉该路径时，复用候选中已识别的纯绘制函数。
          edits.push({ start: decl.end, end: decl.end,
            text: newline + indent + "useEffect(() => { " + renderer.name + "(); }, [" + renderer.name + "]);" });
        }
      }
    }
    for (const frame of callbacks) {
      const schedules: ts.CallExpression[] = [];
      scan(frame.body, n => { if (ts.isCallExpression(n) && callTo(n, "requestAnimationFrame")) schedules.push(n); });
      if (!schedules.length || schedules.length > 2) continue;
      const matched = schedules.find(value => ts.isBinaryExpression(value.parent) &&
        ts.isExpressionStatement(value.parent.parent) && ts.isBlock(value.parent.parent.parent) &&
        ts.isIfStatement(value.parent.parent.parent.parent));
      if (!matched) continue;
      const schedule = matched;
      if (schedule.arguments.length !== 1 || schedule.arguments[0].getText(tree) !== frame.name) continue;
      const assignment = schedule.parent, row = assignment.parent;
      if (!ts.isBinaryExpression(assignment) || !ts.isExpressionStatement(row) || !ts.isBlock(row.parent) ||
          !ts.isIfStatement(row.parent.parent) || row.parent.parent.parent !== frame.body ||
          assignment.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
          !ts.isPropertyAccessExpression(assignment.left) || assignment.left.name.text !== "current" ||
          assignment.right !== schedule) continue;
      const guard = row.parent.parent;
      const branches = row.parent.statements;
      const returned = branches.at(-1);
      if (branches.length !== 2 || guard.elseStatement || !returned ||
          !ts.isReturnStatement(returned) || returned.expression || !ts.isBinaryExpression(guard.expression) ||
          ![ts.SyntaxKind.LessThanToken, ts.SyntaxKind.LessThanEqualsToken].includes(guard.expression.operatorToken.kind) ||
          !ts.isIdentifier(guard.expression.left)) continue;
      const elapsed = guard.expression.left.getText(tree);
      if (!frame.body.statements.some(s => ts.isVariableStatement(s) && s.declarationList.declarations.some(d =>
        d.name.getText(tree) === elapsed && !!d.initializer && ts.isBinaryExpression(d.initializer) &&
        d.initializer.operatorToken.kind === ts.SyntaxKind.MinusToken &&
        ts.isPropertyAccessExpression(d.initializer.right) && d.initializer.right.name.text === "current"))) continue;
      const handle = assignment.left.getText(tree);
      const openTail = schedules.find(n => n !== schedule);
      const tail = openTail && ts.isBinaryExpression(openTail.parent) && ts.isExpressionStatement(openTail.parent.parent) &&
        openTail.parent.parent === frame.body.statements.at(-1) && openTail.parent.getText(tree) === assignment.getText(tree)
        ? openTail.parent.parent : undefined;
      if (openTail && !tail) continue;
      const boot = effects.some(effect => {
        let starts = false, stops = false;
        scan(effect, n => {
          if (!ts.isCallExpression(n)) return;
          if (callTo(n, "requestAnimationFrame") && n.arguments[0]?.getText(tree) === frame.name &&
              ts.isBinaryExpression(n.parent) && n.parent.left.getText(tree) === handle) starts = true;
          if (callTo(n, "cancelAnimationFrame") && n.arguments[0]?.getText(tree) === handle) stops = true;
        });
        return starts && stops;
      });
      if (!boot || frame.body.statements.at(-1) === guard) continue;
      const last = frame.body.statements.at(-1)!;
      let draw = "";
      if (renderer) {
        let already = false;
        scan(frame.body, n => { if (callTo(n, renderer.name)) already = true; });
        if (!already && repaint.length) {
          draw = renderer.name + "();" + newline + indentAt(last.getStart(tree));
        }
      }
      if (tail) {
        if (draw) edits.push({ start: tail.getStart(tree), end: tail.getStart(tree), text: draw });
      } else {
        edits.push({ start: last.end, end: last.end,
          text: newline + indentAt(last.getStart(tree)) + draw + row.getText(tree) });
      }
    }
  });
  let fixes = 0, boundary = source.length;
  for (const edit of edits.sort((a, b) => b.start - a.start)) {
    if (edit.end > boundary) continue;
    source = source.slice(0, edit.start) + edit.text + source.slice(edit.end);
    boundary = edit.start;
    fixes++;
  }
  return { source, fixes };
}
