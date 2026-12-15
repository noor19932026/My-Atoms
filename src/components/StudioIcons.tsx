const lines = {
  shield: "M12 2c3 2 6 3 9 3v6c0 5-4 9-9 11-5-2-9-6-9-11V5c3 0 6-1 9-3ZM8.5 12l2.3 2.3L16 9",
  select: "M3 8V4h5m8 0h5v4M3 16v4h5M7 13l3-3 3 3 3-4 2 2m-5 3 8 2-3 2-1 4z",
  share: "M10 6H5a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-2M12 15V2m-4 4 4-4 4 4",
  copy: "M8 9a1 1 0 0 1 1-1h11a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1zM16 5V3H3v13h2",
  remix: "M3 6h3c5 0 6 12 11 12h4m-3-3 3 3-3 3M3 18h3q2 0 4-4m4-5q1-3 3-3h4m-3-3 3 3-3 3",
  globe: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM2 12h20M12 2q-8 10 0 20 8-10 0-20Z",
  home: "m3 10 9-7 9 7v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM9 17h6",
  compass: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM16 8l-2.5 5.5L8 16l2.5-5.5Z",
  folder: "M3 8h18v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1zM3 8V5a1 1 0 0 1 1-1h6l3 3h7a1 1 0 0 1 1 1",
  panel: "M4 4h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1M9 4v16",
  star: "m12 2.8 2.9 5.9 6.6 1-4.8 4.6 1.2 6.5-5.9-3.1-5.9 3.1 1.2-6.5-4.8-4.6 6.6-1Z",
  plus: "M12 5v14M5 12h14",
  close: "M6 6l12 12M18 6 6 18",
  next: "m9 6 6 6-6 6",
  down: "m6 9 6 6 6-6",
  up: "M12 20V4m-7 7 7-7 7 7",
  arrow: "M4 12h16m-6-6 6 6-6 6",
  grid: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  coin: "M7 3h10l5 7-10 11L2 10zM8 10l4 4 4-4",
  user: "M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM4.5 20c.5-7.5 14.5-7.5 15 0",
  search: "M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0ZM16 16l5 5",
  help: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM9.2 9a2.8 2.8 0 1 1 4.7 2c-1.4 1.1-1.9 1.5-1.9 2.7M12 17h.01",
  history: "M3 5v5h5M3.4 9a9 9 0 1 1 .8 8M12 7v5l3 2",
  check: "m5 12 4.5 5L20 6",
  plan: "M6 3h12a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1M9 8h6M9 12h6M9 16h3",
  spark: "M10 4Q10.5 12 18 13Q10.5 14 10 22Q9 14 2 13Q9 12 10 4ZM19 2v6M16 5h6",
  book: "M12 6Q8 3 2 5v14q6-2 10 1 4-3 10-1V5q-6-2-10 1v14",
  wallet: "M20 8V6H4a1.5 1.5 0 0 1 0-3h13M3 5v14a1 1 0 0 0 1 1h16V8M21 11h-5a2 2 0 0 0 0 4h5z",
  gym: "M2 8v8m3-11v14M19 5v14m3-11v8M5 12h14",
  people: "M13 8a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0ZM2 20q1-11 15 0M17 5q6 3 0 6M18 15q4 1 4 5",
  eye: "M2 12Q12-4 22 12 12 28 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z",
  code: "m7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16",
  compare: "M4 7h16l-4-4M20 17H4l4 4",
  pulse: "M2 12h5l3-9 4 18 3-9h5",
  send: "m3 4 18 8-18 8 3-8Zm3 8h15",
  desktop: "M3 4h18v13H3zM12 17v3m-4 0h8",
  phone: "M8 2h8a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Zm3 17h2",
  refresh: "M20 4v6h-6M4 20v-6h6M20 10a8.3 8.3 0 0 0-16-1m0 5a8.3 8.3 0 0 0 16 1",
  download: "M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5",
  layers: "m2 7 10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5",
  external: "M14 4h6v6m0-6-10 10M10 5H4v15h15v-6",
  menu: "M3 6h18M3 12h18M3 18h18",
  settings: "M3 7h3m5 0h10M3 17h10m5 0h3M11 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0ZM18 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0Z",
};

export type Glyph = keyof typeof lines;

export function Icon({ name, size = 18, solid = false }: { name: Glyph; size?: number; solid?: boolean }) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill={solid ? "currentColor" : "none"}
    stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"><path d={lines[name]} /></svg>;
}

export function Mark({ size = 26 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 32 32" fill="currentColor" aria-hidden="true">
    {[0, 120, 240].map(a => <path key={a} transform={"rotate(" + a + " 16 16)"} d="M14 2C8 2 2 10 3 15c1 4 5 4 8 1L18 7c2-3 0-5-4-5Z"/>)}
    <circle cx="16" cy="16" r="3"/>
  </svg>;
}

// Small project companions share a face but each has its own silhouette.
export function Crew() {
  return <svg className="crew" viewBox="0 0 256 70" aria-hidden="true">
    <g stroke="#f6ad30" fill="#ffcb57" strokeWidth="2" transform="rotate(-11 40 43)">
      <path d="M14 40 15 19 Q16 16 26 25Q35 21 43 25L54 19Q57 18 55 40C60 69 10 69 14 40Z"/>
      <path d="m19 26 2 7 4-4m22 0 5-4-2 8" fill="#ff9249" stroke="none"/>
    </g>
    <g fill="#ff94b8" transform="translate(80,38)">
      {[0,60,120,180,240,300].map(a => <circle key={a} r="12" cy="-14" transform={"rotate("+a+")"}/>)}<circle r="16"/>
    </g>
    <g fill="#78dabe" transform="translate(171 39) rotate(8)">
      <rect x="-23" y="-18" width="47" height="41" rx="16"/>
      <path d="M-3-14Q-25-34-7-31Q1-28 0-18Q7-37 16-28Q19-22 4-14Z"/>
    </g>
    <path fill="#bda5fc" d="M213 20q5-9 10 0l4 9 13 2q9 2 2 9l-9 8 2 11q0 8-8 4l-10-6-11 5q-9 4-7-5l2-11-9-9q-6-7 4-8l11-1Z"/>
    <ellipse cx="125" cy="37" rx="26" ry="25" fill="#7196ff"/>
    <path d="M99 38a26 28 0 0 1 52 0" fill="none" stroke="#2c3876" strokeWidth="4"/>
    <g fill="#4655c9"><rect x="95" y="31" width="10" height="20" rx="5"/><rect x="145" y="31" width="10" height="20" rx="5"/></g>
    {[[35,42,-9],[79,39,6],[125,37,0],[171,40,8],[218,41,6]].map(([x,y,a],i)=>
      <g key={x} transform={"translate("+x+" "+y+") rotate("+a+")"} fill="#202132">
        {i === 4 ? <path d="M-14-4h28q0 12-12 6L0-2l-2 4q-12 6-12-6"/> :
          <><ellipse cx="-6" cy="-1" rx="2" ry="3.6"/><ellipse cx="6" cy="-1" rx="2" ry="3.6"/></>}
        <path d="M-3 4q3 4 6 0" stroke="#202132" strokeLinecap="round" strokeWidth="1.8" fill="none"/>
        {i < 4 && <g opacity=".65" fill={i === 2 ? "#cad9ff" : "#ff7364"}><ellipse cx="-11" cy="3" rx="3.4" ry="2"/><ellipse cx="11" cy="3" rx="3.4" ry="2"/></g>}
      </g>)}
    <path fill="#f9b432" d="m189 7 2 5 5 2-5 2-2 5-2-5-5-2 5-2Z"/>
    <path fill="#8c9fff" d="m55 3 2 5 5 2-5 2-2 5-2-5-5-2 5-2Z"/>
  </svg>;
}
