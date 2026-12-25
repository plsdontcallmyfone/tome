// Files and photos for the composer: read a File into what POST /api/chat takes ({name, mediaType, data}),
// scaling photos down to the configured long edge first. Limits come from GET /api/chat/limits (config chat.*),
// never from constants here. Thumbnails are data: URLs (the extension's page policy allows data: images, not blob:).
import { api } from "./api";

export interface AttachLimits { max: number; maxMb: number; maxBytes: number; imageMaxPx: number; textMaxChars: number; types: string[] }
/** One attachment, ready to send. data: base64 for photos and PDFs, the text itself for text files. */
export interface Attachment { id: string; name: string; mediaType: string; data: string; size: number }

let limitsP: Promise<AttachLimits> | null = null;
export function attachLimits(): Promise<AttachLimits> {
  // an answer without a type list (an older server, a proxy page) counts as no limits, so the composer never breaks on it
  if (!limitsP) limitsP = api<AttachLimits>("/api/chat/limits").then((l) => {
    if (!l || !Array.isArray(l.types) || !Number.isFinite(l.max)) throw new Error("no attachment limits from the server");
    return l;
  }).catch((e) => { limitsP = null; throw e; });
  return limitsP;
}

export const IMAGE = /^image\/(jpeg|png|gif|webp)$/;
export const isText = (t: string) => t.startsWith("text/") || t === "application/json";
const BY_EXT: Record<string, string> = {
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp", pdf: "application/pdf",
  txt: "text/plain", csv: "text/csv", md: "text/markdown", markdown: "text/markdown", json: "application/json",
};
const ext = (name: string) => (name.includes(".") ? name.split(".").pop()!.toLowerCase() : "");
/** The type we send: the browser's, else the name's ending (browsers often leave .md and .csv blank). */
export function typeOf(f: { name: string; type: string }): string {
  const t = f.type === "text/x-markdown" ? "text/markdown" : f.type;
  return BY_EXT[ext(f.name)] && (!t || t === "application/octet-stream" || BY_EXT[ext(f.name)] === t) ? BY_EXT[ext(f.name)]! : t;
}
/** The file input's accept list for the types the server takes. */
export function acceptFor(types: string[]): string {
  const exts = Object.entries(BY_EXT).filter(([, t]) => types.includes(t)).map(([e]) => `.${e}`);
  return [...types, ...exts].join(",");
}
/** A short kind for a chip: the ending of its name, else of its type. */
export function kindLabel(name: string, mediaType: string): string {
  const e = ext(name);
  if (e && e.length <= 8) return e.toUpperCase();
  return mediaType === "application/pdf" ? "PDF" : mediaType.split("/")[1]?.toUpperCase() ?? "FILE";
}
export function sizeLabel(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1_000_000) return `${Math.round(bytes / 1000)} KB`;
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}
/** Bytes of a stored attachment: decoded size of base64, or UTF-8 length of text. */
export function sizeOf(a: { mediaType: string; data: string }): number {
  if (isText(a.mediaType)) return new TextEncoder().encode(a.data).length;
  const pad = a.data.endsWith("==") ? 2 : a.data.endsWith("=") ? 1 : 0;
  return Math.floor((a.data.length * 3) / 4) - pad;
}
export const dataUrl = (a: { mediaType: string; data: string }) => `data:${a.mediaType};base64,${a.data}`;

/** A refusal the composer shows inline. */
export class AttachRefused extends Error {}

const b64 = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ""));
  r.onerror = () => reject(r.error ?? new Error("read failed"));
  r.readAsDataURL(blob);
});
const b64Len = (bytes: number) => Math.ceil(bytes / 3) * 4;
let seq = 0;
const newId = () => `att${Date.now().toString(36)}${(seq++).toString(36)}`;

/** Read one picked, pasted or dropped file. Throws AttachRefused with a sentence to show. */
export async function prepare(file: File, l: AttachLimits): Promise<Attachment> {
  const name = file.name || (file.type.startsWith("image/") ? `pasted.${file.type.split("/")[1] ?? "png"}` : "file");
  const mediaType = typeOf({ name, type: file.type });
  if (!l.types.includes(mediaType)) throw new AttachRefused(`${name}: that kind of file is not supported. Attach a photo, a PDF or a text file.`);
  const cap = l.maxMb * 1_000_000;
  if (isText(mediaType)) {
    const text = await file.text();
    if (text.length > l.textMaxChars) throw new AttachRefused(`${name} is too long. Text files can be up to ${l.textMaxChars.toLocaleString("en-US")} characters.`);
    if (text.includes("\u0000")) throw new AttachRefused(`${name} does not look like a text file.`);
    return { id: newId(), name, mediaType, data: text, size: new TextEncoder().encode(text).length };
  }
  if (mediaType === "application/pdf") {
    if (b64Len(file.size) > cap) throw new AttachRefused(`${name} is too large. PDFs can be up to ${sizeLabel(l.maxBytes)}.`);
    return { id: newId(), name, mediaType, data: await b64(file), size: file.size };
  }
  const img = await scalePhoto(file, mediaType, l);
  if (b64Len(img.blob.size) > cap) throw new AttachRefused(`${name} is too large even after shrinking it. Try a smaller photo.`);
  const outType = img.blob === file ? mediaType : img.blob.type;
  const outName = outType === mediaType ? name : name.replace(/\.[^.]+$/, "") + (outType === "image/png" ? ".png" : outType === "image/webp" ? ".webp" : ".jpg");
  return { id: newId(), name: outName, mediaType: outType, data: await b64(img.blob), size: img.blob.size };
}

/** Small photos inside the edge keep their bytes; the rest are drawn smaller and encoded again. */
const KEEP_AS_IS_BYTES_SHARE = 0.25;

async function scalePhoto(file: File, mediaType: string, l: AttachLimits): Promise<{ blob: Blob }> {
  let bmp: ImageBitmap;
  try { bmp = await createImageBitmap(file); } catch { throw new AttachRefused(`${file.name || "That image"} could not be opened as a photo.`); }
  const long = Math.max(bmp.width, bmp.height);
  const cap = l.maxMb * 1_000_000;
  // inside the edge and well under the cap: send the file as it is (a GIF keeps its frames; the model reads the first)
  if (long <= l.imageMaxPx && b64Len(file.size) <= cap * KEEP_AS_IS_BYTES_SHARE) { bmp.close(); return { blob: file }; }
  let scale = Math.min(1, l.imageMaxPx / long);
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d")!;
  const draw = (s: number) => {
    canvas.width = Math.max(1, Math.round(bmp.width * s));
    canvas.height = Math.max(1, Math.round(bmp.height * s));
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  };
  draw(scale);
  const transparent = mediaType !== "image/jpeg" && hasAlpha(ctx, canvas.width, canvas.height);
  const encode = (type: string, quality?: number) => new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("encode failed"))), type, quality));
  try {
    for (let tries = 0; tries < 6; tries++) {
      let blob: Blob;
      if (transparent) blob = await encode("image/png");
      else {
        // WebP where the browser can write it (Chrome), else JPEG; a lower quality on later tries
        const q = tries === 0 ? 0.85 : 0.72;
        blob = await encode("image/webp", q);
        if (blob.type !== "image/webp") blob = await encode("image/jpeg", q);
      }
      if (b64Len(blob.size) <= cap) return { blob };
      scale *= 0.75;
      draw(scale);
    }
    throw new AttachRefused(`${file.name || "That photo"} is too large even after shrinking it.`);
  } finally { bmp.close(); }
}

function hasAlpha(ctx: CanvasRenderingContext2D, w: number, h: number): boolean {
  const d = ctx.getImageData(0, 0, w, h).data;
  for (let i = 3; i < d.length; i += 4) if (d[i]! < 255) return true;
  return false;
}
