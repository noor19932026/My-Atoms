import ts from "typescript";
import type { Spec } from "../types";
import { redactLog } from "../preview-log";
import { clean } from "./policy";

export type ComponentFact = {
  label: string;
  type: string;
  section?: string;
  binding?: string;
  initial?: string;
  required?: boolean;
};

type Element = ts.JsxElement | ts.JsxSelfClosingElement;
const opening = (el: Element) => ts.isJsxElement(el) ? el.openingElement : el;
const tag = (el: Element) => opening(el).tagName.getText();
const safeLabel = (s: string) => redactLog(clean(s)).slice(0, 80);
function attr(el: Element, key: string) {
  for (const prop of opening(el).attributes.properties) {
    if (!ts.isJsxAttribute(prop) || prop.name.getText() !== key) continue;
    const init = prop.initializer;
    return init && ts.isJsxExpression(init) ? init.expression : init;
  }
}
function literal(value?: ts.Node) {
  return value && ts.isStringLiteralLike(value) ? value.text : "";
}
function text(el: Element): string {
  if (!ts.isJsxElement(el)) return "";
  return el.children.map(child => {
    if (ts.isJsxText(child)) return child.text;
    if (ts.isJsxExpression(child)) return literal(child.expression);
    if (ts.isJsxElement(child) && !/^(select|textarea|script|style|svg)$/.test(tag(child))) return text(child);
    return "";
  }).join("").replace(/\s+/g, " ").trim();
}

function scope(node: ts.Node): ts.Node {
  while (node.parent && !ts.isFunctionLike(node)) node = node.parent;
  return node;
}

// 仅解析静态结构，绝不执行组件或读取预览中的实际表单值。
function fromJsx(source: string) {
  const tree = ts.createSourceFile("App.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const controls: Element[] = [];
  const labels = new Map<string, string>();
  const descriptions = new Map<string, string>();
  const defaults = new Map<string, string>();
  const key = (node: ts.Node, id: string) => scope(node).pos + ":" + id;
  function visit(node: ts.Node) {
    if (ts.isVariableDeclaration(node) && ts.isArrayBindingPattern(node.name) &&
        node.initializer && ts.isCallExpression(node.initializer) &&
        /^(?:React\.)?useState$/.test(node.initializer.expression.getText())) {
      const initial = node.initializer.arguments[0]?.getText();
      const state = node.name.elements[0]?.getText();
      if (state && initial && /^(?:true|false|-?\d{1,9}(?:\.\d+)?)$/.test(initial))
        defaults.set(key(node, state), initial);
    }
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const name = tag(node);
      const id = literal(attr(node, "id"));
      if (id && ts.isJsxElement(node)) descriptions.set(key(node, id), text(node));
      if (name === "label") {
        const id = literal(attr(node, "htmlFor"));
        if (id) labels.set(key(node, id), text(node));
      }
      const plain = /^(?:div|span|strong|small|li|td|th)$/.test(name) && ts.isJsxElement(node) &&
        node.children.every(c => ts.isJsxText(c) || ts.isJsxExpression(c)) &&
        !ts.findAncestor(node, p => ts.isJsxElement(p) && /^(?:h[1-6]|p|label|button|a)$/.test(tag(p)));
      if (plain || /^(?:input|select|textarea|button|a|h[1-6]|legend|summary|output|p|canvas)$/.test(name)) controls.push(node);
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
  const facts: ComponentFact[] = [];
  const headings = new Map<ts.Node, string>();
  for (const el of controls) {
    const name = tag(el);
    const type = name === "input" ? literal(attr(el, "type")) || "text" :
      /^(?:div|span|strong|small|li|td|th)$/.test(name) ? "p" : name;
    if (/^(?:hidden|password|file)$/i.test(type)) continue;
    const value = attr(el, "value") ?? attr(el, "checked") ?? attr(el, "defaultValue");
    const binding = value && ts.isIdentifier(value) ? value.text : undefined;
    const id = literal(attr(el, "id"));
    const wrapper = ts.findAncestor(el, n => ts.isJsxElement(n) && tag(n) === "label");
    const described = literal(attr(el, "aria-labelledby")).split(/\s+/)
      .map(token => descriptions.get(key(el, token))).filter(Boolean).join(" ");
    const label = literal(attr(el, "aria-label")) || described || labels.get(key(el, id)) ||
      (wrapper && ts.isJsxElement(wrapper) && text(wrapper)) ||
      literal(attr(el, "placeholder")) || (name !== "select" && text(el)) ||
      literal(attr(el, "title")) || literal(attr(el, "name")) || binding || id;
    if (!label) continue;
    const safe = safeLabel(label);
    if (!safe || /\[(?:凭据|地址|已隐藏)\]|-----BEGIN/i.test(safe)) continue;
    const region = ts.findAncestor(el, p => ts.isJsxElement(p) &&
      /^(?:section|article|fieldset|aside|header|footer|nav|form)$/.test(tag(p)));
    const owner = scope(el);
    if (/^(?:h[1-6]|legend)$/.test(name)) headings.set(region ?? owner, safe);
    const section = region && headings.get(region) || headings.get(owner);
    const initial = binding ? defaults.get(key(el, binding)) : value && ts.isNumericLiteral(value) ? value.text : undefined;
    facts.push({ label: safe, type: redactLog(type).slice(0, 24),
      ...(section && section !== safe && { section }),
      ...(binding && { binding: redactLog(binding).slice(0, 50) }), ...(initial && { initial }) });
  }
  return facts;
}

export function componentFacts(spec: Spec, prompt: string): ComponentFact[] {
  if (!spec.web) return spec.collections.flatMap(c => c.fields.map(f => ({
    section: safeLabel(c.label), label: safeLabel(f.label),
    type: f.type, binding: safeLabel(c.name + "." + f.name), required: !!f.required,
  })));
  const all = fromJsx(spec.web.tsx);
  // 大页面优先召回问题中的控件，同时维持源码顺序，保留“第三个输入框”等索引。
  const score = (c: ComponentFact) => {
    const term = c.label.split(/[（(]/)[0].trim();
    if ((term && prompt.includes(term)) || (c.binding && prompt.includes(c.binding))) return 3;
    if (c.section && prompt.includes(c.section)) return 2;
    return /^(?:p|h[1-6]|legend)$/.test(c.type) ? 0 : 1;
  };
  const selected = new Set([...all].sort((a, b) => score(b) - score(a)).slice(0, 36));
  return all.filter(c => selected.has(c));
}
