import ts from "typescript";

// Only check provenance here. Semantic interpretation belongs to the answering model.
// Index nontrivial expressions from the actual source, never parse a caller-provided quote as code.
export function expressionEvidence(source: string, normalize: (text: string) => string) {
  const file = ts.createSourceFile("App.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const expressions = new Set<string>();
  function visit(node: ts.Node) {
    if (ts.isExpression(node) && !ts.isIdentifier(node) && !ts.isLiteralExpression(node) &&
        !ts.isJsxElement(node) && !ts.isJsxFragment(node) && !ts.isJsxSelfClosingElement(node) &&
        node.getWidth(file) <= 1600 && node.getChildCount(file) > 1) {
      const text = normalize(node.getText(file));
      if (text.length >= 3) expressions.add(text);
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return (quote: string) => {
    for (const text of expressions) if (quote.includes(text)) return true;
    return false;
  };
}
