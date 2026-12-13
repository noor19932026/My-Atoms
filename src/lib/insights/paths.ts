import ts from "typescript";

export type Interaction = {
  source: string; trigger: string; event: string; handler: string;
  effects: { via: string[]; target: string; line: number; branch: boolean }[];
};

const events = new Map(Object.entries({
  onClick: "点击", onChange: "更改", onInput: "输入", onSubmit: "提交", onKeyDown: "按键",
  onPointerDown: "按下指针", onTouchStart: "触摸", onBlur: "失焦", onDoubleClick: "双击",
}));
const operations = new Map([["create", "新增记录"], ["update", "更新记录"], ["remove", "删除记录"]]);

function functionBody(node: ts.Node | undefined) {
  if (!node) return;
  if (ts.isFunctionDeclaration(node) || ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return node.body;
  if (ts.isVariableDeclaration(node)) {
    const value = node.initializer;
    if (!value) return;
    if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) return value.body;
    if (ts.isCallExpression(value) && /^(React\.)?useCallback$/.test(value.expression.getText())) {
      const fn = value.arguments[0];
      if (fn && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) return fn.body;
    }
  }
}

// 数据操作必须同时存在于当前版本的页面解构、集合钩子实现及其返回对象中。
function collectionMethods(source: string) {
  const result = new Set<string>();
  if (!source || source.length > 64000) return result;
  const hook = ts.createSourceFile("hook.ts", source, ts.ScriptTarget.Latest, true);
  for (const fn of hook.statements) {
    if (!ts.isFunctionDeclaration(fn) || fn.name?.text !== "useCollection" || !fn.body) continue;
    const returned = fn.body.statements.find(ts.isReturnStatement)?.expression;
    if (!returned || !ts.isObjectLiteralExpression(returned)) continue;
    for (const statement of fn.body.statements) {
      if (!ts.isVariableStatement(statement)) continue;
      for (const decl of statement.declarationList.declarations) {
        const name = decl.name.getText();
        if (!operations.has(name) || !returned.properties.some(p => ts.isShorthandPropertyAssignment(p) && p.name.text === name)) continue;
        const body = functionBody(decl);
        if (body && ts.isBlock(body) && body.statements.some(row => {
          if (!ts.isExpressionStatement(row)) return false;
          const expr = ts.isAwaitExpression(row.expression) ? row.expression.expression : row.expression;
          return ts.isCallExpression(expr) && expr.expression.getText() === "db." + name;
        })) result.add(name);
      }
    }
  }
  return result;
}

// 只在内存中绑定当前草稿的语法树。不读取磁盘、解析第三方模块或执行源码。
export function paths(files: Record<string, string>, web: boolean, clean: (s: string, max: number) => string) {
  const output: Interaction[] = [];
  const methods = web ? new Set<string>() : collectionMethods(files["src/hooks/useCollection.ts"]);
  const trees = new Map<string, ts.SourceFile>();
  let remaining = 420000;
  for (const [name, source] of Object.entries(files)) {
    if (web ? name !== "src/App.tsx" : !/^src\/pages\/[A-Za-z0-9_]+\.tsx$/.test(name)) continue;
    if (source.length > remaining || trees.size >= 24) break;
    remaining -= source.length;
    trees.set(name, ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX));
  }
  if (!trees.size) return output;
  const checker = ts.createProgram([...trees.keys()], {
    noLib: true, noResolve: true, noEmit: true, types: [], jsx: ts.JsxEmit.Preserve,
  }, {
    getSourceFile: path => trees.get(path), fileExists: path => trees.has(path),
    readFile: () => undefined, writeFile() {}, getDefaultLibFileName: () => "", getCurrentDirectory: () => "",
    getCanonicalFileName: name => name, useCaseSensitiveFileNames: () => true, getNewLine: () => "\n",
  }).getTypeChecker();
  const declaration = (id: ts.Identifier) => checker.getSymbolAtLocation(id)?.valueDeclaration;
  function fromModule(id: ts.Identifier, moduleName: string) {
    const declarations = checker.getSymbolAtLocation(id)?.declarations;
    if (!declarations?.length) return moduleName === "react"; // 构建器注入未绑定的 React hooks。
    return declarations.some(decl => {
      if (!ts.isImportSpecifier(decl) && !ts.isImportClause(decl) && !ts.isNamespaceImport(decl)) return false;
      if (ts.isImportSpecifier(decl) && decl.propertyName && decl.propertyName.text !== id.text) return false;
      const imported = ts.findAncestor(decl, ts.isImportDeclaration);
      return imported && ts.isStringLiteral(imported.moduleSpecifier) && imported.moduleSpecifier.text === moduleName;
    });
  }
  for (const [file, tree] of trees) {
    if (!clean(file, 96)) continue;
    const line = (node: ts.Node) => tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1;
    function trace(handler: ts.Expression, result: Interaction) {
      let budget = 900;
      const stack = new Set<ts.Node>();
      function follow(expr: ts.Node, via: string[], branch: boolean) {
        if (via.length > 4 || budget <= 0) return;
        const decl = ts.isIdentifier(expr) ? declaration(expr) : expr;
        if (!decl || stack.has(decl) || decl.getSourceFile() !== tree) return;
        const body = functionBody(decl);
        if (!body) return;
        stack.add(decl);
        function walk(node: ts.Node, conditional: boolean) {
          if (--budget < 0 || result.effects.length >= 16 || ts.isFunctionLike(node)) return;
          const guarded = conditional || ts.isIfStatement(node) || ts.isConditionalExpression(node) ||
            ts.isTryStatement(node) || ts.isSwitchStatement(node) || ts.isIterationStatement(node, false) ||
            (ts.isBinaryExpression(node) && ["&&", "||", "??"].includes(node.operatorToken.getText()));
          if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
            const id = node.expression, bound = declaration(id);
            if (bound && ts.isBindingElement(bound) && ts.isVariableDeclaration(bound.parent.parent)) {
              const source = bound.parent.parent.initializer;
              if (source && ts.isCallExpression(source)) {
                const hook = source.expression.getText();
                const base = ts.isPropertyAccessExpression(source.expression) ? source.expression.expression : source.expression;
                let target = "";
                if (ts.isArrayBindingPattern(bound.parent) && bound.parent.elements[1] === bound &&
                    /^(React\.)?use(State|Reducer)$/.test(hook) && ts.isIdentifier(base) && fromModule(base, "react")) {
                  const state = clean(bound.parent.elements[0].getText(), 42);
                  if (state) target = (hook.endsWith("Reducer") ? "派发到 " : "写入状态 ") + state;
                }
                const key = (bound.propertyName ?? bound.name).getText();
                const collection = source.arguments[0];
                if (!web && hook === "useCollection" && ts.isIdentifier(base) && fromModule(base, "../hooks/useCollection") &&
                    methods.has(key) && collection && ts.isStringLiteral(collection)) {
                  const name = clean(collection.text, 48);
                  if (name) target = operations.get(key) + " · " + name;
                }
                if (target) result.effects.push({ via, target, line: line(node), branch: guarded });
              }
            } else {
              const name = clean(id.text, 40);
              if (name) follow(id, [...via, name], guarded);
            }
          }
          ts.forEachChild(node, child => walk(child, guarded));
        }
        walk(body, branch);
        stack.delete(decl);
      }
      follow(handler, [], false);
      result.effects.sort((a, b) => Number(b.target.includes("记录 · ")) - Number(a.target.includes("记录 · ")));
    }
    function visit(node: ts.Node) {
      if (output.length >= 60) return;
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        const attrs = node.attributes.properties.filter(ts.isJsxAttribute);
        const literal = (key: string) => {
          const v = attrs.find(a => a.name.getText() === key)?.initializer;
          return v && ts.isStringLiteral(v) ? v.text : "";
        };
        if (/^(password|file|hidden)$/i.test(literal("type"))) return;
        const text = ts.isJsxElement(node.parent) ? node.parent.children.filter(ts.isJsxText).map(n => n.text.trim()).join("") : "";
        const label = clean(literal("aria-label") || text || literal("placeholder") || literal("id"), 42);
        for (const attr of attrs) {
          const event = events.get(attr.name.getText());
          const value = attr.initializer;
          if (!event || !value || !ts.isJsxExpression(value) || !value.expression) continue;
          const expr = value.expression;
          const handler = ts.isIdentifier(expr) ? clean(expr.text, 40) :
            ts.isArrowFunction(expr) || ts.isFunctionExpression(expr) ? "内联处理" : "动态处理";
          const result: Interaction = { source: file + ":" + line(attr),
            trigger: label || clean(node.tagName.getText(), 26) || "控件", event,
            handler: handler || "处理函数", effects: [] };
          trace(expr, result);
          output.push(result);
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(tree);
  }
  return output;
}
