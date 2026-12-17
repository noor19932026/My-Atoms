import { z } from "zod";

const number = z.number().int().min(0).max(100000);
const coordinate = z.number().int().min(-100000).max(100000);
const node = z.object({
  tag: z.enum(["main","section","article","header","footer","nav","aside","div","form","label","h1","h2","h3","h4","h5","h6",
    "p","span","button","a","input","textarea","select","canvas","img","output","ul","ol","li","table","tr","td","th","svg","dialog","other"]),
  keys: z.array(z.string().regex(/^e[0-9a-f]{8}$/)).max(22),
  order: number, dialog: z.boolean(), font: number,
  width: number, height: number, x: coordinate, y: coordinate,
}).strict();

export const livePath = z.array(node).min(1).max(16);
export const liveSelection = z.object({
  kind: z.literal("live"), versionId: z.string().min(1).max(100), viewport: z.enum(["desktop","mobile"]),
  width: number.positive(), height: number.positive(), nodes: livePath, trail: z.array(node).max(4),
}).strict();
export type LiveSelection = z.infer<typeof liveSelection>;
