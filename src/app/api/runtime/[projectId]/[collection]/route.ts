import { NextRequest } from "next/server";
import { uid, withRecords } from "@/lib/store";
import type { Field } from "@/lib/types";

export const dynamic = "force-dynamic";
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET,POST,PATCH,DELETE,OPTIONS",
  "access-control-allow-headers": "content-type, x-app-token",
  "access-control-max-age": "86400",
};

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: CORS });


function validate(body: Record<string, unknown>, fields: Field[]) {
  // 字段白名单 + 类型校验：只接受 Spec 里声明过的字段
  const clean: Record<string, unknown> = Object.create(null);
  for (const field of fields) {
    const v = Object.hasOwn(body, field.name) ? body[field.name] : undefined;
    if (v === undefined || v === null || (typeof v === "string" && !v.trim())) {
      if (field.required) return json({ error: `「${field.label}」为必填项`, reason: "required" }, 400);
      continue;
    }
    if (field.type === "number") {
      const n = Number(v);
      if (!Number.isFinite(n) || !["string", "number"].includes(typeof v)) return json({ error: `「${field.label}」必须是数字`, reason: "number" }, 400);
      clean[field.name] = n;
    } else if (field.type === "boolean") {
      if (typeof v !== "boolean") return json({ error: "布尔值无效" }, 400);
      clean[field.name] = v;
    } else {
      if (typeof v !== "string") return json({ error: "文本无效" }, 400);
      const s = v;
      if (field.type === "date" && (!/^\d{4}-\d{2}-\d{2}$/.test(s) ||
          !Number.isFinite(Date.parse(s)) || new Date(s).toISOString().slice(0, 10) !== s)) {
        return json({ error: "日期无效", reason: "date" }, 400);
      }
      if (s.length > 2000) return json({ error: `「${field.label}」内容超过 2000 个字符`, reason: "length" }, 400);
      if (field.type === "select" && field.options && !field.options.includes(s)) {
        return json({ error: `「${field.label}」取值不在允许范围`, reason: "option" }, 400);
      }
      clean[field.name] = s;
    }
  }


  return clean;
}

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS });
}

async function handle(req: NextRequest, ctx: { params: Promise<{ projectId: string; collection: string }> }) {
  const { projectId, collection } = await ctx.params;
  const token = req.headers.get("x-app-token");
  if (!token) return json({ error: "缺少访问授权" }, 401);
  let body: Record<string, unknown> = {};
  if (req.method === "POST" || req.method === "PATCH") {
    const raw = await req.text();
    if (Buffer.byteLength(raw) > 65536) return json({ error: "记录过大" }, 413);
    try {
      body = JSON.parse(raw);
    } catch {
      return json({ error: "JSON 无效" }, 400);
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "记录无效" }, 400);
  }
  const reading = req.method === "GET" || req.method === "HEAD";
  const visible = (row: { data: Record<string, unknown> }, fields: Field[]) => {
    const data = Object.fromEntries(fields.filter(f => Object.hasOwn(row.data, f.name)).map(f => [f.name, row.data[f.name]]));
    return { ...row, data };
  };
  const list = (rows: { body?: unknown }[], fields: Field[]) =>
    json({ data: rows.map(r => visible(JSON.parse(String(r.body)), fields)) });
  const result = withRecords(projectId, token, collection, (sql, subject, fields) => {
    const scope = [subject, collection];
    if (reading) {
      const rows = sql.prepare("SELECT body FROM records WHERE subject=? AND collection=? ORDER BY rowid DESC").all(...scope);
      return list(rows, fields);
    }
    if (req.method === "DELETE") {
      const id = req.nextUrl.searchParams.get("id");
      if (!id) return json({ error: "缺少 id" }, 400);
      const deleted = sql.prepare("DELETE FROM records WHERE subject=? AND collection=? AND id=?").run(...scope, id);
      return json({ ok: deleted.changes === 1 });
    }
    if (req.method === "PATCH") {
      const id = req.nextUrl.searchParams.get("id");
      if (!id) return json({ error: "缺少记录编号" }, 400);
      const previous = sql.prepare("SELECT body FROM records WHERE subject=? AND collection=? AND id=?")
        .get(...scope, id);
      if (!previous) return json({ error: "记录不存在或已被删除" }, 404);
      const row = JSON.parse(String(previous.body));
      const data = validate({ ...row.data, ...body }, fields);
      if (data instanceof Response) return data;
      // 保留当前表单未包含的历史字段，避免切换版本后丢数据。
      for (const field of fields) delete row.data[field.name];
      Object.assign(row.data, data);
      row.updatedAt = Date.now();
      sql.prepare("UPDATE records SET body=? WHERE subject=? AND collection=? AND id=?")
        .run(JSON.stringify(row), ...scope, id);
      return json({ data: visible(row, fields) });
    }
    const data = validate(body, fields);
    if (data instanceof Response) return data;
    const count = sql.prepare("SELECT count(*) AS n FROM records WHERE subject=? AND collection=?").get(...scope);
    if (Number(count?.n) >= 2000) return json({ error: "已达记录上限" }, 409);
    const row = { id: uid("r_"), data, createdAt: Date.now() };
    sql.prepare("INSERT INTO records VALUES(?,?,?,?)").run(...scope, row.id, JSON.stringify(row));
    return json({ data: row });
  }, reading ? list : undefined);
  if (result instanceof Response) return result;
  if (result === 403) return json({ error: "历史版本只允许读取" }, 403);
  return json({ error: result === 409 ? "版本已更新，请刷新" : result === 401 ? "授权已失效，请刷新" : "未知集合" }, result);
}

export { handle as GET, handle as POST, handle as PATCH, handle as DELETE };
