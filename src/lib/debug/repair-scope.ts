import ts from "typescript";
import type { DebugEvidence } from "./types";

export type RepairRange = { startLine: number; endLine: number };

// 给同一组件内相互依赖的故障点一个不重叠的编辑区间，界面和其他模块留在边界外。
export function repairRange(source: string, evidence: DebugEvidence[]): RepairRange | undefined {
  const signals = evidence.filter(item => item.source === "source" && item.location?.file === "src/App.tsx" &&
    /^(?:callback|frame|draw)\./.test(item.code ?? ""));
  if (new Set(signals.map(item => item.code?.split(".")[0])).size < 2 || source.length > 100_000) return;
  const lines = signals.map(item => item.location!.line);
  const tree = ts.createSourceFile("src/App.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const lineAt = (pos: number) => tree.getLineAndCharacterOfPosition(pos).line + 1;
  const first = Math.min(...lines), last = Math.max(...lines);
  let block: ts.Block | undefined;
  function visit(node: ts.Node) {
    if (lineAt(node.getStart(tree)) > first || lineAt(node.end - 1) < last) return;
    if (ts.isBlock(node) && ts.isFunctionLike(node.parent)) block = node;
    ts.forEachChild(node, visit);
  }
  visit(tree);
  if (!block) return;
  const statements = block.statements.filter(node => lineAt(node.getStart(tree)) <= last && lineAt(node.end - 1) >= first);
  if (statements.length < 2 || statements.some(ts.isReturnStatement)) return;
  const start = statements[0].getStart(tree), stop = statements.at(-1)!.end;
  const startLine = lineAt(start), endLine = lineAt(stop - 1);
  const startOffset = tree.getPositionOfLineAndCharacter(startLine - 1, 0);
  const endOffset = source.indexOf("\n", stop);
  if (source.slice(startOffset, start).trim() || source.slice(stop, endOffset < 0 ? source.length : endOffset).trim() ||
      endLine - startLine > 200 || stop - start > 14000) return;
  return { startLine, endLine };
}
