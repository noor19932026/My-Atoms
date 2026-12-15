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
  const objects=[];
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
    if(objects.length>=8 || dx<2 || dy<2 || dx>w*0.65 || dy>h*0.65 ||
       todo.length<dx*dy*0.23 || dx*dy>w*h*0.24) return ambiguous();
    objects.push([(l+r+1)/2/w*box.width,(t+b+1)/2/h*box.height,
      dx/w*box.width,dy/h*box.height,todo.length]);
  }
  if(objects.length===1) return objects[0];
  if(!objects.length) return ambiguous();
  return {...ambiguous(), objects};
}"""


def valid_point(p):
    return isinstance(p, list) and len(p) in (4, 5) and all(
        isinstance(v, (int, float)) and math.isfinite(v) and abs(v) < 100000 for v in p)


def point(locator):
    p = locator.evaluate(SAMPLE)
    if p == {"blank": True}:
        return BLANK
    if isinstance(p, dict) and isinstance(p.get("frame"), list) and len(p["frame"]) == 3:
        return p
    return p if valid_point(p) else None


def foreground(points):
    # 先找持续不变的部件，再检查剩下的是否只有一个可信目标。
    # 只识别有限场景，不根据大小猜测多个同时运动的对象。
    frames = []
    for frame in points:
        objects = frame.get("objects", []) if isinstance(frame, dict) else []
        if len(objects) < 2 or not all(valid_point(p) and len(p) == 5 for p in objects):
            return None
        frames.append({tuple(p) for p in objects})
    still = set.intersection(*frames)
    if not still:
        return None
    chosen = []
    for frame in frames:
        active = frame - still
        if len(active) != 1:
            return None
        selected = next(iter(active))
        if selected[4] < max(p[4] for p in still) * 0.5:
            return None  # 小装饰的活动不能替代场景中主要目标的位移。
        chosen.append(list(selected))
    return chosen


def track(points):
    if any(isinstance(p, dict) for p in points):
        return foreground(points)
    return points if points and all(valid_point(p) for p in points) else None


def ambiguous_motion(points):
    """解释缺失证据；指纹变化不证明目标运动，输出不含像素或指纹值。"""
    missing = sum(p is None for p in points)
    blank = sum(p is BLANK for p in points)
    if missing or blank:
        return f"{len(points)} 次采样，{missing} 次未能读取，{blank} 次画布均色，无法确认连续位移"
    frames = [p for p in points if isinstance(p, dict)]
    if frames and len(frames) == len(points):
        changes = sum(a["frame"] != b["frame"] for a, b in zip(frames, frames[1:]))
        count = max(len(p.get("objects", [])) for p in frames)
        detail = f"同时检测到最多 {count} 个对象" if count else "没有独立的紧凑目标"
        return f"{len(frames)} 次画布采样，帧内容变化 {changes} 次，{detail}，无法锁定唯一运动轨迹"
    return f"{len(points)} 次采样，目标大小、位置或数量变化，无法锁定唯一运动轨迹"


def settled_entry(points):
    """忽略点击后一次性的场景换挡，要求旧场景短暂静止且新场景随后的轨迹连续。"""
    if len(points) < 7 or not isinstance(points[0], dict) or not points[0].get("objects"):
        return points
    for offset in range(2, min(5, len(points) - 4)):
        if not all(p == points[0] for p in points[:offset]):
            break
        suffix = points[offset:]
        observed = trajectory(suffix)
        if observed and observed[0] in ("up", "down", "left", "right"):
            return suffix
    return points


def restarted(initial, previous, samples):
    """核对先前确有位移、重开接近初始位置且恢复运行。仅比较几何量。"""
    origin = initial.get("objects", []) if isinstance(initial, dict) else [initial]
    origin = [p for p in origin if valid_point(p)]
    old = track(previous)
    old_motion = trajectory(previous, startup=True)
    headings = ("up", "down", "left", "right")
    if not origin or not old or not old_motion or old_motion[0] not in headings:
        return None, "缺少初始位置或重开前的稳定轨迹"
    reliable = False
    for offset in range(min(5, len(samples) - 3)):
        window = samples[offset:]
        motion = trajectory(window)
        new = track(window)
        if not new or not motion or motion[0] not in headings:
            continue
        reliable = True
        first = new[0]
        steps = sorted(math.hypot(b[0] - a[0], b[1] - a[1]) for a, b in zip(new, new[1:])
                       if math.hypot(b[0] - a[0], b[1] - a[1]) >= 1)
        one_step = steps[len(steps) // 2] if steps else 0
        # 某些应用重开时先执行一次更新才第一次绘制。只容许实测的一次步长。
        radius = max(6, min(44, max(max(first[2:4]) * 0.9, one_step * 1.1)))
        near = [q for q in origin if all(0.6 * q[i] <= first[i] <= 1.6 * q[i] for i in (2, 3)) and
                math.hypot(first[0] - q[0], first[1] - q[1]) <= radius]
        if len(near) == 1 and math.hypot(old[-1][0] - near[0][0], old[-1][1] - near[0][1]) > radius * 1.6:
            return True, "重开前已离开初始位置，重开后返回初始位置附近并重新移动"
    return (False, "重开后虽有运动，未观测到目标返回初始位置") if reliable else (None, "重开后没有唯一可核对的运动轨迹")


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
        points = foreground(points)
        if not points:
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
    lengths = [math.hypot(*delta) for delta in changes]
    if max(lengths) > 4 * sorted(lengths)[len(lengths) // 2]:
        return None
    directions = []
    for dx, dy in changes:
        if abs(dx) > abs(dy)*1.4:
            directions.append("right" if dx > 0 else "left")
        elif abs(dy) > abs(dx)*1.4:
            directions.append("down" if dy > 0 else "up")
        else:
            directions.append("diagonal")
    return (directions[0] if len(set(directions)) == 1 else "mixed"), detail
