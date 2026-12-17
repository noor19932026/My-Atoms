"""读取当前隔离页布局。只有显式视觉请求才传出一次性脱敏 PNG，常规观察只保留摘要。"""
from base64 import b64encode
from hashlib import sha256

from playwright.sync_api import Error


MEASURE = r"""(root, controls) => {
  const tags = new Set(('main section article header footer nav aside div form label h1 h2 h3 h4 h5 h6 ' +
    'p span button a input textarea select canvas img output ul ol li table tr td th svg dialog').split(' '));
  const num = n => Math.max(-100000, Math.min(100000, Math.round(n)));
  const percentage = ratio => Math.min(100,Math.max(0,Math.round(ratio*100)));
  const intersect = (a,b) => Math.max(0, Math.min(a.right,b.right)-Math.max(a.left,b.left)) *
    Math.max(0, Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top));
  const viewport = {left:0,top:0,right:innerWidth,bottom:innerHeight};
  const visible = el => {
    const box = el.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && el.checkVisibility({opacityProperty:true,visibilityProperty:true});
  };
  // 只按结构定位，引用不含页面名、选择器、标签文案或属性值。兄弟结构变化后拒绝旧序号。
  const ref = path => {
    let hash = 2166136261;
    for (let i=0; i<path.length; i++) hash = Math.imul(hash ^ path.charCodeAt(i), 16777619);
    return 'e' + (hash>>>0).toString(16).padStart(8,'0');
  };
  const rgb = text => {
    const match = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(text);
    return match ? match.slice(1).map(Number) : null;
  };
  const luminance = channels => {
    const [r,g,b] = channels.map(v => v/255)
      .map(v => v<=.04045 ? v/12.92 : ((v+.055)/1.055)**2.4);
    return .2126*r+.7152*g+.0722*b;
  };
  const ratio = (a,b) => {
    const x=luminance(a), y=luminance(b);
    return Math.round(100*(Math.max(x,y)+.05)/(Math.min(x,y)+.05))/100;
  };
  const composite = (color, base) => {
    const opaque = rgb(color);
    if (opaque) return opaque;
    const m=/^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/.exec(color);
    if (!m || !base) return;
    const alpha=Number(m[4]);
    return base.map((v,i)=>v*(1-alpha)+Number(m[i+1])*alpha);
  };
  // 从外到内逐层合成纯色背景。渐变、位图、滤镜及分组透明度没有可靠的单一背景值。
  const layers = new WeakMap();
  function surface(el) {
    if (!el) return [255,255,255];
    if (layers.has(el)) return layers.get(el);
    const s=getComputedStyle(el);
    const under=surface(el.parentElement);
    const color=under && s.opacity==='1' && s.filter==='none' && s.mixBlendMode==='normal' &&
      s.backgroundImage==='none' && s.backdropFilter==='none' ? composite(s.backgroundColor, under) : undefined;
    layers.set(el,color);
    return color;
  }
  function paint(el,style) {
    const result={};
    const bg=surface(el), parent=surface(el.parentElement);
    if (!bg || !parent) return result;
    result.backgroundContrast=ratio(bg,parent);
    result.backgroundLuminance=Math.round(luminance(bg)*10000)/10000;
    if ([...el.childNodes].some(n=>n.nodeType===3 && n.nodeValue.trim())) {
      const fg=composite(style.color,bg);
      if (fg) result.contrast=ratio(fg,bg);
    }
    if (style.borderImageSource!=='none') return result;
    const widths=[], contrasts=[], edges=[];
    for (const side of ['Top','Right','Bottom','Left']) {
      const prefix='border'+side;
      const width=parseFloat(style[prefix+'Width']);
      const color=composite(style[prefix+'Color'], style.backgroundClip==='border-box' ? bg : parent);
      if (!color) return result;
      widths.push(['none','hidden'].includes(style[prefix+'Style']) ? 0 : width);
      contrasts.push(ratio(color,parent));
      edges.push({side:side.toLowerCase(),width,color});
    }
    result.borderWidth=Math.min(...widths);
    result.borderContrast=result.borderWidth ? Math.min(...contrasts) : 1;
    if (result.borderWidth && el.childElementCount<=64) {
      // 只检查直接贴边的实色盒，不猜测图像、阴影或绘制内容。
      const box=el.getBoundingClientRect(), adjacent=[];
      for (const child of el.children) {
        if (!visible(child) || getComputedStyle(child).backgroundColor==='rgba(0, 0, 0, 0)') continue;
        const fill=surface(child);
        if (!fill) continue;
        const rect=child.getBoundingClientRect();
        for (const {side,width,color} of edges) {
          if (Math.abs(Math.abs(box[side]-rect[side])-width)<.75) adjacent.push(ratio(color,fill));
        }
      }
      if (adjacent.length) result.borderInnerContrast=Math.min(...adjacent);
    }
    return result;
  }
  function readability(el, style) {
    const baselines = new Set();
    const range = document.createRange();
    for (const part of el.childNodes) {
      if (part.nodeType!==3 || !part.length || part.length>12000) continue;
      range.selectNodeContents(part);
      for (const r of range.getClientRects()) if (r.width>0 && r.height>0) baselines.add(Math.round(r.top));
    }
    if (!baselines.size) return {};
    const lineHeight=parseFloat(style.lineHeight), weight=parseInt(style.fontWeight,10);
    return {lines:num(baselines.size), ...(Number.isFinite(weight) && {fontWeight:num(weight)}),
      ...(Number.isFinite(lineHeight) && {lineHeight:num(lineHeight)})};
  }
  function occlusion(el, box, style) {
    // 相交只描述几何关系。能否点击另外用视口内九点命中测试观察。
    let overlap=0, covered=0;
    const siblings=el.parentElement?.children;
    const compare = siblings && siblings.length<=64;
    if (compare) for (const other of siblings) {
      if (other===el || !visible(other)) continue;
      overlap=Math.max(overlap,intersect(box,other.getBoundingClientRect()));
    }
    const left=Math.max(0,box.left), top=Math.max(0,box.top);
    const width=Math.min(innerWidth,box.right)-left, height=Math.min(innerHeight,box.bottom)-top;
    if (width>0 && height>0 && style.pointerEvents!=='none') {
      for (const x of [.2,.5,.8]) for (const y of [.2,.5,.8]) {
        const hit=document.elementFromPoint(left+width*x,top+height*y);
        if (!hit || !el.contains(hit)) covered++;
      }
      return {covered:percentage(covered/9), ...(compare && {overlap:percentage(overlap/(box.width*box.height))})};
    }
    return compare ? {overlap:percentage(overlap/(box.width*box.height))} : {};
  }
  function layout(el, descendants) {
    if (descendants.length < 2 || descendants.length > 256) return {};
    let cells = descendants;
    const first = descendants[0];
    if (first.childElementCount > 1 && descendants.length*first.childElementCount<=256 &&
        descendants.every(e=>e.localName===first.localName && e.childElementCount===first.childElementCount)) {
      const nested = descendants.flatMap(e=>[...e.children]);
      if (nested.every(e=>e.localName===nested[0].localName)) cells=nested;
    }
    if (!cells.every(visible)) return {};
    const box = el.getBoundingClientRect();
    const rects = cells.map(e=>e.getBoundingClientRect());
    const axis = name => {
      const points = rects.map(r=>r[name]).sort((a,b)=>a-b);
      const values = [];
      for (const p of points) if (!values.length || p-values.at(-1)>1) values.push(p);
      return values.length;
    };
    const rows=axis('top'), cols=axis('left');
    const regular = rows*cols===rects.length && rects.every((r,i) =>
      r.left>=box.left-1 && r.top>=box.top-1 && r.bottom<=box.bottom+1 && r.right<=box.right+1 &&
      Math.abs(r.width-rects[0].width)<=1 && Math.abs(r.height-rects[0].height)<=1 &&
      rects.every((other,j)=>i===j || other.right<=r.left+1 || r.right<=other.left+1 ||
        r.bottom<=other.top+1 || other.bottom<=r.top+1));
    return {rows,cols,cells:rects.length,regular:Number(regular)};
  }
  // 与 debug.py 的 locate 使用同一排序，不能以报告中的显示顺序推断控件序号。
  const targets = new Map();
  const capture = controls?._capture === true;
  if (capture) delete controls._capture;
  const lookup = typeof controls === 'string';
  for (const [family,selector] of Object.entries(lookup ? {} : controls)) {
    let index=0;
    for (const node of document.querySelectorAll(selector)) {
      const box=node.getBoundingClientRect();
      if (!box.width || !box.height || getComputedStyle(node).visibility!=='visible') continue;
      targets.set(node, family+':'+(++index));
      if (index>=99) break;
    }
  }
  const items = [];

  let visited = 0;
  function visit(el, parent, key, depth) {
    if (depth>48 || visited>=600 || el.matches('script,style,noscript,template,input[type=file],input[type=password]')) return;
    visited++;
    const tag = depth===0 ? 'root' : tags.has(el.localName) ? el.localName : 'other';
    const own = depth && el.id && el.id.length<=100 && root.querySelectorAll('#'+CSS.escape(el.id)).length===1
      ? ref('id:'+tag+':'+el.id) : ref((parent || '') + ':' + key + ':' + tag);
    if (lookup) {
      if (own===controls) items.push(el);
      if (tag!=='svg') for (let i=0;i<el.children.length && visited<600;i++)
        visit(el.children[i], own, i+'/'+el.children.length, depth+1);
      return;
    }
    const box = el.getBoundingClientRect();
    const shown = visible(el);
    const style = getComputedStyle(el);
    const display = style.display.replace(/^inline-/, '');
    const children = [...el.children];
    // Explicit tracks, an ineffective display mode and zero-area cells together identify a collapsed grid.
    // Exclude hidden tabs, intentional overlays and layouts that have a usable fallback.
    const collapsedGrid = !shown && (box.width>0 || box.height>0) && style.display==='block' &&
      style.gridTemplateColumns!=='none' && style.gridTemplateRows!=='none' &&
      el.checkVisibility({opacityProperty:true,visibilityProperty:true}) &&
      children.length>=2 && children.length<=1024 && children.every(child=>{
        const r=child.getBoundingClientRect();
        return (!r.width || !r.height) && child.checkVisibility({opacityProperty:true,visibilityProperty:true});
      });
    // 仅内部比对用，类名和 ID 不离开浏览器。
    const keys=[el.localName,...[...el.classList].slice(0,20).map(c=>'.'+c)];
    if (el.id) keys.push('#'+el.id);
    let hitMask;
    if (capture && shown && intersect(box,viewport)>0) {
      hitMask=0;
      for (let i=0;i<25;i++) {
        const x=box.left+box.width*(i%5+.5)/5, y=box.top+box.height*(Math.floor(i/5)+.5)/5;
        if (el.contains(document.elementFromPoint(x,y))) hitMask |= 1<<i;
      }
    }
    items.push({
      ...(hitMask!==undefined && {hitMask}), tag, ref:own, depth, ...(parent && {parent}), ...(collapsedGrid && {collapsedGrid:children.length}),
      display: ['block','grid','flex','inline','contents','none'].includes(display) ? display : 'other',
      visible:Number(shown), children:num(children.length),
      x:num(box.x),y:num(box.y),width:num(box.width),height:num(box.height),
      fontSize:num(parseFloat(style.fontSize)||0),
      inView:shown ? Math.max(intersect(box,viewport) ? 1 : 0, percentage(intersect(box,viewport)/(box.width*box.height))) : 0,
      ...(shown && readability(el,style)), ...(shown && occlusion(el,box,style)),
      overflowX:num(Math.max(0, depth===0 ? document.documentElement.scrollWidth-innerWidth : el.scrollWidth-el.clientWidth)),
      overflowY:num(Math.max(0, depth===0 ? document.documentElement.scrollHeight-innerHeight : el.scrollHeight-el.clientHeight)),
      ...(el.matches(':disabled') && {disabled:true}),
      ...(shown && targets.has(el) && {target:targets.get(el)}),
      paintKeys:keys.filter(k=>k.length<=120).map(ref), ...(shown && paint(el,style)), ...(shown && layout(el,children))
    });
    if (tag==='svg') return;
    for (let i=0;i<children.length && items.length<600;i++) {
      visit(children[i], own, i+'/'+children.length, depth+1);
    }
  }
  visit(root,null,0,0);
  return items;
}"""


# 固定探针只返回几何数值。引用沿用首屏采集的结构路径，结构变动后不猜测新目标。
BOX = r"""el => {
  const visible = e => e.checkVisibility({opacityProperty:true,visibilityProperty:true}) &&
    e.getBoundingClientRect().width>0 && e.getBoundingClientRect().height>0;
  if (!el || !visible(el)) return null;
  const r=el.getBoundingClientRect(), style=getComputedStyle(el);
  const hasText=[...el.childNodes].some(node=>node.nodeType===3 && node.nodeValue.trim()) ||
    el.matches("input,textarea,select");
  const facts={x:r.x,y:r.y,width:r.width,height:r.height,fontSize:hasText ? parseFloat(style.fontSize) : null,
    centerX:r.x+r.width/2-innerWidth/2,centerY:r.y+r.height/2-innerHeight/2,
    fitX:Math.max(0,el.scrollWidth-el.clientWidth),fitY:Math.max(0,el.scrollHeight-el.clientHeight),
    inView:r.left>=0 && r.top>=0 && r.right<=innerWidth && r.bottom<=innerHeight};
  facts.parents=[];
  for (let p=el.parentElement; p && facts.parents.length<6; p=p.parentElement) {
    const box=p.getBoundingClientRect();
    facts.parents.push([Math.round(box.x),Math.round(box.width)]);
    if (p===document.body) break;
  }
  if (facts.inView && style.pointerEvents!=='none') {
    facts.covered=0;
    for (const x of [.2,.5,.8]) for (const y of [.2,.5,.8]) {
      const hit=document.elementFromPoint(r.x+r.width*x,r.y+r.height*y);
      if (!hit || !el.contains(hit)) facts.covered++;
    }
  }
  if (el.childElementCount<=256) {
    const boxes=[...el.children].filter(visible).map(e=>e.getBoundingClientRect()).sort((a,b)=>a.left-b.left);
    facts.row=boxes.length;
    if (boxes.length>=2) {
      const gaps=boxes.slice(1).map((b,i)=>b.left-boxes[i].right);
      const widths=boxes.map(b=>b.width);
      const centers=boxes.map(b=>b.y+b.height/2);
      facts.aligned=Math.max(...centers)-Math.min(...centers)<=1 && Math.min(...gaps)>=-0.01 &&
        boxes.every(b=>b.left>=r.left-1 && b.right<=r.right+1 && b.top>=r.top-1 && b.bottom<=r.bottom+1);
      facts.rowCenter=(boxes[0].left+boxes.at(-1).right-r.left-r.right)/2;
      facts.equalWidth=Math.max(...widths)-Math.min(...widths);
      facts.minGap=Math.min(...gaps);
      facts.maxGap=Math.max(...gaps);
    }
  }
  return facts;
}"""


def check_layout(page, target, expected, unique):
    if target.startswith("@ref:"):
        facts = page.locator("#root").evaluate(
            "(root,ref)=>{const els=(" + MEASURE + ")(root,ref);return els.length===1?(" +
            BOX + ")(els[0]):null}", target[5:])
    else:
        facts = unique(page, target).evaluate(BOX)
    if not facts:
        return None, "布局目标失效、不可见或无法唯一定位"
    if target == "@page":
        facts.update(page.evaluate("""()=>({fitX:Math.max(0,document.documentElement.scrollWidth-innerWidth),
                                          fitY:Math.max(0,document.documentElement.scrollHeight-innerHeight)})"""))
    results, details = [], []
    for token in expected.split():
        key, _, value = token.partition("=")
        actual = facts.get(key)
        if key == "size":
            w, h = map(int, value.split("x"))
            width, height = facts["width"], facts["height"]
            ok, text = abs(width-w)<.5 and abs(height-h)<.5, f"{width:g}×{height:g} px"
        elif key == "uncovered" and "covered" in facts:
            ok, text = facts["covered"] == 0, f"遮挡 {facts['covered']}/9 点"
        elif key in ("equalGap", "gap") and "minGap" in facts:
            low, high = facts["minGap"], facts["maxGap"]
            ok = high-low <= 1 if not value else max(abs(low-int(value)), abs(high-int(value))) < .5
            text = f"间距 {low:g}–{high:g} px"
        elif actual is None:
            ok, text = None, key + " 无法测量"
        elif key == "row":
            ok = actual == int(value) and facts.get("aligned", False)
            text = f"{actual} 项" + ("横排" if facts.get("aligned") else "未在容器内排成一行")
        elif key == "inView":
            ok, text = actual, "完整在视口内" if actual else "超出视口"
        else:
            labels = {"fitX":"横向溢出", "fitY":"纵向溢出", "centerX":"水平偏移", "centerY":"垂直偏移",
                      "rowCenter":"组中心偏移", "equalWidth":"宽度差", "width":"宽", "height":"高", "fontSize":"字号"}
            ok = abs(actual-int(value)) < .5 if value else abs(actual) <= (0 if key in ("fitX","fitY") else 1)
            text = f"{labels.get(key,key)} {actual:g} px"
        results.append(ok)
        details.append(text)
    if False in results and target != "@page" and facts["parents"]:
        chain = " → ".join(f"{x}/{width}" for x, width in facts["parents"])
        return False, "，".join(details)[:280], "祖先容器从内向外的左坐标/宽度（px）" + chain
    return (False if False in results else None if None in results else True), "，".join(details)[:280]


# 屏蔽普通表单、富文本、敏感标记以及凭据与联系信息。屏蔽发生在临时页面，不能降级到未遮蔽截图。
PRIVATE = r"""text => /(?:-----BEGIN|(?:https?|file|blob|data):|(?:bearer|basic)\s+\S+|\b(?:sk-|ghp_|github_pat_)[\w-]{8,}|eyJ[\w-]+\.[\w.-]+|\b[\da-f]{32,}\b|(?:password|passwd|secret|cookie|authorization|token|api[_-]?key|密码|密钥|令牌|身份证|银行卡|手机号|地址|住址)\s*[:=：]\s*\S|[\w.+-]{1,80}@[\w.-]{1,100}\.[\w-]+|\b1[3-9]\d{9}\b|\d{14,19}[Xx]?|\+\d{1,3}[\s-][\d\s-]{7,})/i.test(text)"""
MASK = "[data-atoms-visual-private]"


def prepare_capture(page):
    # 仅惰性标记含敏感绘制的画布。普通游戏画布应当保留其真实像素。
    page.add_init_script("""(() => {
      const sensitive = (""" + PRIVATE + """);
      for (const method of ['fillText','strokeText']) {
        const proto = CanvasRenderingContext2D.prototype, original = proto[method];
        proto[method] = function(text,...args) {
          if (typeof text==='string' && sensitive(text)) this.canvas.setAttribute('data-atoms-visual-private','');
          return Reflect.apply(original,this,[text,...args]);
        };
      }
    })()""")


def mask_private(page):
    # 手段限于本次隔离渲染的 DOM 和文字绘制，不对位图内容做 OCR。
    page.evaluate("""() => {
      const sensitive = (""" + PRIVATE + """);
      for (const animation of document.getAnimations()) animation.pause();
      const nodes = [...document.body.querySelectorAll('*')];
      if (nodes.length>6000) throw Error();
      const marked = new Set();
      for (const el of nodes.reverse()) {
        if (el.matches('script,style,template,noscript')) continue;
        let redact = el.matches('input,textarea,select,[contenteditable],[role=textbox],[data-private],[data-sensitive],[data-mask],[data-atoms-visual-private],a[href^="tel:"],a[href^="mailto:"]');
        for (const node of el.childNodes) {
          if (node.nodeType===3 && (node.length>12000 || sensitive(node.nodeValue))) redact=true;
        }
        if (!redact) {
          const children = [...el.children];
          if (children.length>0 && children.length<16 && !children.some(c=>marked.has(c))) {
            const text=el.textContent;
            if (text.length<=256 && sensitive(text)) redact=true;
          }
          if (sensitive(el.getAttribute('alt')||'') || sensitive(getComputedStyle(el,'::before').content) ||
              sensitive(getComputedStyle(el,'::after').content)) redact=true;
        }
        if (redact) {
          el.setAttribute('data-atoms-visual-private','');
          marked.add(el);
        } else if ([...el.children].some(c=>marked.has(c))) marked.add(el);
      }
    }""")


def measure(page, controls, capture=False):
    if capture:
        mask_private(page)
    try:
        items = page.locator("#root").evaluate(MEASURE, {**controls, "_capture": True} if capture else controls)
    except Error:
        if not capture:
            raise
        # Only the layout probe may fail open. A failed privacy mask above still prevents capture.
        items = []
    result = {"elements": items}
    try:
        if capture:
            image = page.screenshot(timeout=3000, type="png", scale="css", full_page=False,
                                    mask=[page.locator(MASK)], mask_color="#64748b",
                                    style=MASK + "," + MASK + " *{visibility:hidden!important}")
            if len(image) <= 2_800_000:
                result["image"] = "data:image/png;base64," + b64encode(image).decode("ascii")
        else:
            result["screenshotHash"] = sha256(page.screenshot(timeout=2000)).hexdigest()
    except Error:
        pass  # 像素采集失败不丢弃已取得的布局证据。
    return result
