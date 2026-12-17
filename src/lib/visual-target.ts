export type Rect = { x:number; y:number; width:number; height:number };
export type NodeBox = Rect & { ref:string; tag:string; depth?:number; parent?:string; covered?:number; hitMask?:number };

export function atPoint<T extends NodeBox>(items:T[], x:number, y:number) {
  const hits = items.filter(e=>x>=e.x && x<e.x+e.width && y>=e.y && y<e.y+e.height);
  const rank = (e:T) => {
    const i=Math.floor(5*(x-e.x)/e.width)+5*Math.floor(5*(y-e.y)/e.height);
    return e.hitMask===undefined ? 1 : (e.hitMask & (1<<i)) ? 2 : 0;
  };
  return hits.sort((a,b)=>rank(b)-rank(a) || (b.depth??0)-(a.depth??0) || a.width*a.height-b.width*b.height);
}

export function ancestors<T extends NodeBox>(items:T[], start:T) {
  const path:T[]=[start];
  while (path.length<49) {
    const parent=items.find(e=>e.ref===path[0].parent);
    if (!parent || path.includes(parent)) break;
    path.unshift(parent);
  }
  return path;
}

export function regionTargets<T extends NodeBox>(items:T[], box:Rect) {
  const matches=items.filter(e=>e.tag!=="root" && e.covered!==100).flatMap(e=>{
    const w=Math.min(e.x+e.width,box.x+box.width)-Math.max(e.x,box.x);
    const h=Math.min(e.y+e.height,box.y+box.height)-Math.max(e.y,box.y);
    if (w<=0 || h<=0) return [];
    const a=w*h, area=e.width*e.height;
    return [{e, overlap:a/(area+box.width*box.height-a), fraction:a/area}];
  }).sort((a,b)=>b.overlap-a.overlap);
  // A free rectangle is never used as the size of an element.
  const exact=matches[0]?.overlap>=.82 && matches[0].overlap-(matches[1]?.overlap??0)>.12 ? matches[0].e : undefined;
  const enclosed=matches.filter(m=>m.fraction>=.75).map(m=>m.e);
  const ids=new Set(enclosed.map(e=>e.ref));
  const group=enclosed.filter(e=>!e.parent || !ids.has(e.parent)).slice(0,20);
  const paths=group.map(e=>ancestors(items,e));
  const common=paths.length>1 ? paths[0].findLast(e=>e.tag!=="root" && paths.every(path=>path.includes(e))) : undefined;
  return {exact,common,group,choices:matches.slice(0,12).map(m=>m.e)};
}
