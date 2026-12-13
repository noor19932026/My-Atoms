import ts from "typescript";

const controls = new Set(["start", "pause", "resume", "restart", "stop"]);
const effects = new Set(["collision", "click", "score"]);

// 只允许固定的直接调用。生成代码不能传入数据、音高、播放时间、音轨或外部地址。
function action(node: ts.Identifier) {
  const member = node.parent;
  if (!ts.isPropertyAccessExpression(member) || member.expression !== node || member.questionDotToken) return;
  const call = member.parent;
  if (!ts.isCallExpression(call) || call.expression !== member || call.questionDotToken) return;
  const name = member.name.text;
  if (controls.has(name) && call.arguments.length === 0) return name;
  const value = call.arguments[0];
  if (name === "play" && call.arguments.length === 1 && ts.isStringLiteralLike(value) && effects.has(value.text))
    return value.text;
}

export function gameAudioCalls(source: string): Set<string> {
  const found = new Set<string>();
  if (!source.includes("gameAudio")) return found;
  const tree = ts.createSourceFile("App.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  function visit(node: ts.Node) {
    if (ts.isIdentifier(node) && node.text === "gameAudio") {
      const key = action(node);
      if (key) found.add(key);
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
  return found;
}

const restricted = new Set([
  "Audio", "AudioContext", "webkitAudioContext", "OfflineAudioContext", "webkitOfflineAudioContext",
  "AudioBuffer", "AudioBufferSourceNode", "OscillatorNode", "AudioWorkletNode", "MediaRecorder",
  "createOscillator", "createBufferSource", "decodeAudioData", "speechSynthesis", "SpeechSynthesisUtterance",
  "getUserMedia", "showOpenFilePicker", "FileReader", "captureStream",
]);

export function invalidGameAudio(node: ts.Node, game: boolean) {
  if (ts.isIdentifier(node) && node.text === "gameAudio") return !game || !action(node);
  if (!game) return false;
  if (ts.isIdentifier(node)) return restricted.has(node.text);
  if (ts.isStringLiteralLike(node)) {
    if (/^\s*data:audio\//i.test(node.text)) return true;
    if (ts.isElementAccessExpression(node.parent)) return restricted.has(node.text);
    if (ts.isCallExpression(node.parent) && /^(?:audio|video)$/i.test(node.text) &&
        /(?:^|\.)createElement(?:NS)?$/.test(node.parent.expression.getText())) return true;
  }
  if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
    const tag = node.tagName.getText().toLowerCase();
    if (tag === "audio" || tag === "video") return true;
    if (tag === "input") return node.attributes.properties.some(attr => {
      if (!ts.isJsxAttribute(attr) || attr.name.getText().toLowerCase() !== "type") return false;
      const value = attr.initializer && ts.isJsxExpression(attr.initializer) ? attr.initializer.expression : attr.initializer;
      return value && ts.isStringLiteralLike(value) && value.text.toLowerCase() === "file";
    });
  }
  return false;
}
