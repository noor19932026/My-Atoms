"""仅在隔离调试页安装。传出事件与 API 调用次数，不传参数、对象内容或像素。"""
import json
import secrets

CODES = ("input", "frame", "timer", "draw", "dom")

REACT_ERRORS = """key => {
  const frames = [];
  Object.defineProperty(window, key, {value: () => frames.splice(0)});
  addEventListener("atoms:uncaught", event => {
    if (frames.length >= 8) return;
    const stack = event.detail instanceof Error ? event.detail.stack : "";
    const source = typeof stack === "string" ? stack.slice(0,10000).split("\\n").slice(1) : [];
    frames.push(source.filter(line=>/^\\s+at /.test(line))
      .flatMap(line=>[...line.matchAll(/https:\\/\\/debug\\.invalid\\/:(\\d{1,7}):(\\d{1,7})\\)?\\s*$/g)])
      .slice(0,8).map(match=>[Number(match[1]),Number(match[2])]));
  });
}"""

INSTALL = """key => {
  const counts = Object.create(null);
  const add = key => { counts[key] = Math.min(100000, (counts[key] || 0) + 1); };
  const apply = Reflect.apply;
  const define = Object.defineProperty;
  const snapshot = () => {
    const result = {...counts};
    for (const key of Object.keys(counts)) counts[key] = 0;
    return result;
  };
  define(window, key, {value:snapshot});
  for (const event of ['click','input','change','keydown','pointerdown','touchstart'])
    addEventListener(event, e => { if (e.isTrusted) add('input'); }, true);
  for (const [name, kind] of [['requestAnimationFrame','frame'],['setTimeout','timer'],['setInterval','timer']]) {
    const original = window[name];
    window[name] = function (callback, ...args) {
      if (typeof callback !== 'function') return apply(original,this,[callback,...args]);
      return apply(original,this,[function (...values) {
        add(kind);
        return apply(callback,this,values);
      },...args]);
    };
  }
  const countDraw = (proto, methods) => {
    for (const name of methods) {
      const original = proto?.[name];
      if (!original) continue;
      proto[name] = function (...args) {
        const result = apply(original,this,args);
        if (this.canvas?.isConnected) add('draw');
        return result;
      };
    }
  };
  countDraw(window.CanvasRenderingContext2D?.prototype,
    ['clearRect','fillRect','strokeRect','fill','stroke','drawImage','putImageData','fillText','strokeText']);
  countDraw(window.WebGLRenderingContext?.prototype,['clear','drawArrays','drawElements']);
  countDraw(window.WebGL2RenderingContext?.prototype,['clear','drawArrays','drawElements']);
  addEventListener('DOMContentLoaded', () => {
    const root = document.getElementById('root');
    if (root) new MutationObserver(records => {
      if (records.length) add('dom');
    }).observe(root,{subtree:true,childList:true,attributes:true,characterData:true});
  },{once:true});
}"""


class Probe:
    def __init__(self, page):
        self.page = page
        self.key = "_atoms_" + secrets.token_hex(16)
        page.add_init_script("(" + INSTALL + ")(" + json.dumps(self.key) + ")")

    def read(self, step):
        values = self.page.evaluate("key => window[key]?.()", self.key) or {}
        return [{"code": code, "step": step, "count": values[code]}
                for code in CODES
                if isinstance(values.get(code), int) and 0 < values[code] <= 100000]


class ReactErrors:
    def __init__(self, page):
        self.page = page
        self.key = "_atoms_errors_" + secrets.token_hex(16)
        page.add_init_script("(" + REACT_ERRORS + ")(" + json.dumps(self.key) + ")")

    def read(self):
        return self.page.evaluate("key => window[key]?.()", self.key) or []
