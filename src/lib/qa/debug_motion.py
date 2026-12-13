"""宿主固定的采样器。仅返回几何量，不返回图像或像素。"""
import math

# 与定位失败、不可见、采样异常和多目标帧分开，只有完整像素均一时才产生。
BLANK = object()

# 用邻域连通性定位背景上唯一的紧凑对象，排除纯背景、全屏变化、多目标及纹理复杂的场景。
SAMPLE = """el => {
  const box = el.getBoundingClientRect();
  if (!el.checkVisibility({opacityProperty:true, visibilityProperty:true}) ||
      box.width < 1 || box.height < 1 || box.bottom <= 0 || box.top >= innerHeight ||
      box.right <= 0 || box.left >= innerWidth) return null;
  if (el.localName !== 'canvas')
    return [box.x+box.width/2, box.y+box.height/2, box.width, box.height];
  // 整帧摘要只能证明未观察到任何变化，绝不能作为运动通过的依据。
  const ambiguous=()=>{
    if(!el.width || !el.height || el.width*el.height>1500000) return null;
    const copy=document.createElement("canvas");
    copy.width=el.width; copy.height=el.height;
    const c=copy.getContext("2d",{willReadFrequently:true});
    c.drawImage(el,0,0);
    const rgba=new Uint32Array(c.getImageData(0,0,el.width,el.height).data.buffer);
    let hash=2166136261, distinct=false;
    for(let i=0;i<rgba.length;i++){
      hash=Math.imul(hash^rgba[i],16777619);
      if(rgba[i]!==rgba[0]) distinct=true;
    }
    return distinct ? {frame:[el.width,el.height,hash]} : {blank:true};
  };
  const k = Math.min(1, 192/Math.max(el.width, el.height));
  const w = Math.round(el.width*k), h = Math.round(el.height*k);
  if (w < 8 || h < 8) return null;
  const tmp=document.createElement('canvas');
  tmp.width=w; tmp.height=h;
  const ctx=tmp.getContext('2d', {willReadFrequently:true});
  ctx.imageSmoothingEnabled=false;
  ctx.drawImage(el,0,0,w,h);
  const px=ctx.getImageData(0,0,w,h).data;
  const hist=new Map();
  let bg=0, max=0;
  for(let i=0;i<px.length;i+=4) {
    const key=(px[i]>>4)*4096+(px[i+1]>>4)*256+(px[i+2]>>4)*16+(px[i+3]>>4);
    const count=(hist.get(key)||0)+1; hist.set(key,count);
    if(count>max){bg=i;max=count;}
  }
  if(max<w*h*0.52) return ambiguous();
  const mask=new Uint8Array(w*h);
  for(let n=0;n<w*h;n++){
    const i=n*4;
    mask[n]= Math.abs(px[i]-px[bg])+Math.abs(px[i+1]-px[bg+1])+
             Math.abs(px[i+2]-px[bg+2])+Math.abs(px[i+3]-px[bg+3]) > 72;
  }
  let object=null;
  for(let start=0;start<mask.length;start++){
    if(!mask[start]) continue;
    const todo=[start]; mask[start]=0;
    let l=w,t=h,r=0,b=0;
    for(let i=0;i<todo.length;i++){
      const n=todo[i], x=n%w,y=Math.floor(n/w);
      l=Math.min(l,x);t=Math.min(t,y);r=Math.max(r,x);b=Math.max(b,y);
      for(const pos of [x?n-1:-1,x<w-1?n+1:-1,n-w,n+w]){
        if(mask[pos]){mask[pos]=0;todo.push(pos);}
      }
    }
    const dx=r-l+1,dy=b-t+1;
    if(todo.length<5) continue;
    if(object || dx<2 || dy<2 || dx>w*0.65 || dy>h*0.65 ||
       todo.length<dx*dy*0.23 || dx*dy>w*h*0.24) return ambiguous();
    object=[(l+r+1)/2/w*box.width,(t+b+1)/2/h*box.height,
      dx/w*box.width,dy/h*box.height,todo.length];
  }
  return object || ambiguous();
}"""


def point(locator):
    p = locator.evaluate(SAMPLE)
    if p == {"blank": True}:
        return BLANK
    if isinstance(p, dict) and isinstance(p.get("frame"), list) and len(p["frame"]) == 3:
        return p
    if not isinstance(p, list) or len(p) not in (4, 5):
        return None
    if not all(isinstance(v, (int, float)) and math.isfinite(v) and abs(v) < 100000 for v in p):
        return None
    return p


def trajectory(points, *, startup=False):
    skipped = 0
    if startup:
        while skipped < min(2, len(points) // 4) and points[skipped] is BLANK:
            skipped += 1
        if skipped:
            points = points[skipped:]
            if len(points) < 4 or any(not isinstance(p, list) or len(p) != 5 for p in points):
                return None
    if any(p is BLANK for p in points):
        return None
    if len(points) < 3 or not all(points):
        return None
    if any(isinstance(p, dict) for p in points):
        if all(p == points[0] for p in points):
            return "unchanged", f"{len(points)} 次完整画布采样均相同，未观测到任何位移"
        return None
    if any(len(p) != len(points[0]) for p in points):
        return None
    for i in range(2, len(points[0])):
        sizes = [p[i] for p in points]
        if max(sizes) > min(sizes)*1.45 + 1:
            return None
    changes = []
    last = points[0]
    for current in points[1:]:
        dx, dy = current[0]-last[0], current[1]-last[1]
        if math.hypot(dx, dy) >= 1:
            changes.append((dx, dy))
            last = current
    x = points[-1][0]-points[0][0]
    y = points[-1][1]-points[0][1]
    detail = f"{len(points)} 次采样，{len(changes)} 次位移，净位移 ({x:.1f}, {y:.1f}) px"
    if skipped:
        detail = f"跳过 {skipped} 个启动空帧，" + detail
    if not changes:
        return "still", detail
    if len(changes) < 2:
        return "once", detail
    directions = []
    for dx, dy in changes:
        if abs(dx) > abs(dy)*1.4:
            directions.append("right" if dx > 0 else "left")
        elif abs(dy) > abs(dx)*1.4:
            directions.append("down" if dy > 0 else "up")
        else:
            directions.append("diagonal")
    return (directions[0] if len(set(directions)) == 1 else "mixed"), detail
