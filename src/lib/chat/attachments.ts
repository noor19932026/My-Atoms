import sharp from "sharp";
import { visionStatus, withChatFiles } from "../llm";

// The proxy allows 8 MiB. Keep the whole JSON request, including base64, below 5 MiB.
export async function readChatBody(request: Request, smallLimit?: number) {
  const max = 5 * 1024 * 1024;
  const tooLarge = () => Response.json({ error: "消息过大，请减少附件或缩小图片。" }, { status: 413 });
  if (Number(request.headers.get("content-length")) > max) return tooLarge();
  const reader = request.body?.getReader();
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    while (reader) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.length;
      if (size > max) {
        await reader.cancel();
        return tooLarge();
      }
      chunks.push(Buffer.from(chunk.value));
    }
    const body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
    if (!body || typeof body !== "object" || Array.isArray(body)) throw Error();
    if (smallLimit && size > smallLimit && !body.attachments) return tooLarge();
    return body as Record<string, unknown>;
  } catch {
    return Response.json({ error: "请求格式无效" }, { status: 400 });
  }
}

export async function attached(raw: unknown, work: () => Promise<Response>) {
  if (raw === undefined) return work();
  const bad = (error: string) => Response.json({ error }, { status: 400 });
  if (!raw || typeof raw !== "object" || !("consent" in raw) || raw.consent !== true ||
      !("images" in raw) || !Array.isArray(raw.images) || raw.images.length > 3 ||
      Object.keys(raw).some(k => !["images", "document", "consent"].includes(k)))
    return bad("每次最多 3 张图片和 1 份文档，请确认发送。");
  const doc = "document" in raw ? raw.document : undefined;
  if (doc !== undefined && (typeof doc !== "string" || !doc.trim() || [...doc].length > 8000 ||
      Buffer.byteLength(doc) > 24576 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffd]/.test(doc)))
    return bad("只接受 UTF-8 纯文本，最多 8,000 字符、24 KiB。");
  if (!doc && !raw.images.length) return bad("附件为空。");
  if (raw.images.length && !visionStatus().enabled) return bad("视觉模型未启用，图片未发送。");
  const images: string[] = [];
  for (const url of raw.images) {
    try {
      const prefix = "data:image/jpeg;base64,";
      if (typeof url !== "string" || url.length > 1500000 || !url.startsWith(prefix)) throw Error();
      const bytes = Buffer.from(url.slice(prefix.length), "base64");
      if (bytes.toString("base64") !== url.slice(prefix.length)) throw Error();
      const image = sharp(bytes, { limitInputPixels: 1600000, failOn: "warning" });
      const info = await image.metadata();
      if (info.format !== "jpeg" || !info.width || !info.height || Math.max(info.width, info.height) > 1600) throw Error();
      const clean = await image.rotate().jpeg({ quality: 90 }).toBuffer();
      images.push("data:image/jpeg;base64," + clean.toString("base64"));
    } catch {
      return bad("图片损坏或超过压缩限制，请重新选择。");
    }
  }
  return withChatFiles({ images, document: doc }, work);
}
