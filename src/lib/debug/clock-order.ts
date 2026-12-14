import ts from "typescript";

function stopsBeforeUpdate(node: ts.Statement) {
  if (ts.isReturnStatement(node)) return !node.expression;
  if (!ts.isBlock(node) || !node.statements.length) return false;
  const tail = node.statements.at(-1)!;
  if (!ts.isReturnStatement(tail) || tail.expression) return false;
  // 只允许异步安排下一帧的 guard。含同步业务副作用的 guard 交给模型修正。
  return node.statements.slice(0, -1).every(row => {
    if (!ts.isExpressionStatement(row)) return false;
    const expr = ts.isBinaryExpression(row.expression) && row.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken
      ? row.expression.right : row.expression;
    return ts.isCallExpression(expr) && ts.isIdentifier(expr.expression) && expr.expression.text === "requestAnimationFrame";
  });
}

// 规范化模型候选中相邻的三个语句。业务阈值、更新逻辑、绘制和 UI 仍由候选实现并接受同一套运行验证。
export function normalizeClockOrder(source: string) {
  if (source.length > 100_000) return { source, fixes: 0 };
  const tree = ts.createSourceFile("src/App.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const changes: { start: number; end: number; text: string }[] = [];
  function visit(node: ts.Node) {
    if (ts.isBlock(node) && (ts.isArrowFunction(node.parent) || ts.isFunctionExpression(node.parent)) &&
        ts.isCallExpression(node.parent.parent) && ts.isIdentifier(node.parent.parent.expression) &&
        ["useCallback", "requestAnimationFrame"].includes(node.parent.parent.expression.text)) {
      const fn = node.parent;
      for (let i = 0; i + 2 < node.statements.length; i++) {
        const [setup, write, guard] = node.statements.slice(i, i + 3);
        if (!ts.isVariableStatement(setup) || !(setup.declarationList.flags & ts.NodeFlags.Const) ||
            setup.declarationList.declarations.length !== 1 || !ts.isExpressionStatement(write) ||
            !ts.isBinaryExpression(write.expression) || write.expression.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
            !ts.isIfStatement(guard) || guard.elseStatement || !stopsBeforeUpdate(guard.thenStatement) ||
            !ts.isBinaryExpression(guard.expression) ||
            ![ts.SyntaxKind.LessThanToken, ts.SyntaxKind.LessThanEqualsToken].includes(guard.expression.operatorToken.kind)) continue;
        const local = setup.declarationList.declarations[0], elapsed = local.initializer;
        if (!ts.isIdentifier(local.name) || !elapsed || !ts.isBinaryExpression(elapsed) ||
            elapsed.operatorToken.kind !== ts.SyntaxKind.MinusToken || !ts.isIdentifier(elapsed.left) ||
            !ts.isPropertyAccessExpression(elapsed.right) || elapsed.right.name.text !== "current" ||
            !ts.isIdentifier(elapsed.right.expression) ||
            !fn.parameters.some(p => ts.isIdentifier(p.name) && p.name.getText(tree) === elapsed.left.getText(tree)) ||
            write.expression.left.getText(tree) !== elapsed.right.getText(tree) ||
            write.expression.right.getText(tree) !== elapsed.left.getText(tree) ||
            guard.expression.left.getText(tree) !== local.name.text ||
            guard.thenStatement.getText(tree).includes(elapsed.right.getText(tree)) ||
            guard.expression.right.getText(tree).includes(elapsed.right.getText(tree))) continue;
        const start = write.getStart(tree);
        const indentation = source.slice(source.lastIndexOf("\n", start - 1) + 1, start);
        if (indentation.trim()) continue;
        const end = guard.end;
        changes.push({ start, end, text: source.slice(write.end, end).trimStart() +
          (source.includes("\r\n") ? "\r\n" : "\n") + indentation + source.slice(start, write.end) });
        i += 2;
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
  let boundary = source.length, fixes = 0;
  for (const change of changes.sort((a, b) => b.start - a.start)) {
    if (change.end > boundary) continue;
    source = source.slice(0, change.start) + change.text + source.slice(change.end);
    boundary = change.start;
    fixes++;
  }
  return { source, fixes };
}
