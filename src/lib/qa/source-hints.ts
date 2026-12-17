import ts from "typescript";
import type { WebContent } from "../web/types";
import type { PreviewElement } from "./debug";

function hash(s:string) {
  let value=2166136261;
  for(let i=0;i<s.length;i++)value=Math.imul(value^s.charCodeAt(i),16777619);
  return "e"+(value>>>0).toString(16).padStart(8,"0");
}

// Only expose line numbers, not raw DOM attributes, CSS selectors or component source.
export function sourceHints(web?:WebContent) {
  const nodes=new Map<string,{line:number; keys:string[]}[]>();
  const styles=new Map<string,number[]>();
  if (web) {
    const file=ts.createSourceFile("App.tsx",web.tsx,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
    function visit(node:ts.Node) {
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        const tag=node.tagName.getText(file);
        const keys:string[]=[];
        for (const a of node.attributes.properties) {
          if (!ts.isJsxAttribute(a) || !a.initializer || !ts.isStringLiteral(a.initializer)) continue;
          const name=a.name.getText(file);
          if (name==="className" || name==="id")
            for (const token of a.initializer.text.split(/\s+/)) keys.push(hash((name==="id"?"#":".")+token));
        }
        if (!nodes.has(tag)) nodes.set(tag,[]);
        nodes.get(tag)!.push({line:file.getLineAndCharacterOfPosition(node.getStart(file)).line+1,keys});
      }
      ts.forEachChild(node,visit);
    }
    visit(file);
    let line=1, offset=0;
    for (const m of web.css.matchAll(/([^{}]+)\{/g)) {
      const end=m.index!+m[0].length;
      line+=web.css.slice(offset,end).split("\n").length-1;
      offset=end;
      for (const token of m[1].match(/[.#]?[\w-]+/g)??[]) {
        const id=hash(token);
        if (!styles.has(id)) styles.set(id,[]);
        if (styles.get(id)!.length<4) styles.get(id)!.push(line);
      }
    }
  }
  return ({paintKeys=[],...e}:PreviewElement)=>{
    const candidates=nodes.get(e.tag)??[];
    const matches=candidates.filter(n=>n.keys.length && n.keys.every(k=>paintKeys.includes(k)));
    const source=matches.length===1?matches[0]:candidates.length===1 && !candidates[0].keys.length?candidates[0]:undefined;
    const cssLines=[...new Set(paintKeys.flatMap(k=>styles.get(k)??[]))].slice(0,5);
    return {...e,...(source && {sourceLine:source.line}),...(cssLines.length && {cssLines})};
  };
}
