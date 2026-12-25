// Files and photos a user attaches to a chat message. The composer sends them with POST /api/chat; this checks
// each one against config (count, size, type, and the file's own first bytes for images and PDFs) and turns it
// into the content block the model reads: an image block, a PDF document block, or a plain text document block
// (https://platform.claude.com/docs/en/build-with-claude/vision, .../pdf-support, .../citations).
// The file name rides along as `title`: a real field on document blocks; on image blocks it is ours only and
// history() takes it off before anything goes to the model.
import { z } from "zod";
import { config } from "@tome/db";

export const IMAGE_TYPES = ["image/jpeg", "image/png", "image/gif", "image/webp"] as const;
const TEXT_TYPES = ["text/plain", "text/csv", "text/markdown", "application/json"];
/** Every type this code can build a block for; config chat.attachment_types can only narrow it. */
export const KNOWN_TYPES = [...IMAGE_TYPES, "application/pdf", ...TEXT_TYPES];

export interface AttachLimits { max: number; maxMb: number; maxBytes: number; imageMaxPx: number; textMaxChars: number; types: string[]; keep: number; bodyMb: number }

export async function attachLimits(): Promise<AttachLimits> {
  const [max, maxMb, imageMaxPx, textMaxChars, types, keep, bodyMb] = await Promise.all([
    config<number>("chat.attachments_max"), config<number>("chat.attachment_max_mb"), config<number>("chat.image_max_px"),
    config<number>("chat.text_attachment_max_chars"), config<string[]>("chat.attachment_types"), config<number>("chat.attachments_keep"),
    config<number>("chat.max_body_mb"),
  ]);
  const mb = Number(maxMb);
  return {
    max: Number(max), maxMb: mb,
    // the cap is on the base64 text; a file of this many bytes encodes to exactly that
    maxBytes: Math.floor((mb * 1_000_000 * 3) / 4),
    imageMaxPx: Number(imageMaxPx), textMaxChars: Number(textMaxChars),
    types: (Array.isArray(types) ? types : []).filter((t) => KNOWN_TYPES.includes(t)),
    keep: Number(keep), bodyMb: Number(bodyMb),
  };
}

/** What the client may know: count, size, types and the photo edge. */
export function publicLimits(l: AttachLimits) {
  return { max: l.max, maxMb: l.maxMb, maxBytes: l.maxBytes, imageMaxPx: l.imageMaxPx, textMaxChars: l.textMaxChars, types: l.types };
}

export const AttachmentIn = z.object({
  name: z.string().trim().min(1).max(200),
  mediaType: z.string().max(100),
  // base64 for images and PDFs, the text itself for text files
  data: z.string().min(1),
});
export type AttachmentIn = z.infer<typeof AttachmentIn>;

/** A refusal the composer can show as is. */
export class AttachmentError extends Error {}

const startsWith = (b: Buffer, sig: number[], at = 0) => sig.every((x, i) => b[at + i] === x);
/** The type a file's first bytes say it is, for the binary types we take. */
export function sniff(b: Buffer): string | null {
  if (startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWith(b, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith(b, [0x47, 0x49, 0x46, 0x38])) return "image/gif";
  if (startsWith(b, [0x52, 0x49, 0x46, 0x46]) && startsWith(b, [0x57, 0x45, 0x42, 0x50], 8)) return "image/webp";
  if (startsWith(b, [0x25, 0x50, 0x44, 0x46, 0x2d])) return "application/pdf";
  return null;
}

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
/** Names are shown back to the user and the model: one line, no control characters. */
const cleanName = (s: string) => s.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 120) || "file";

export type AttachBlock =
  | { type: "image"; source: { type: "base64"; media_type: string; data: string }; title: string }
  | { type: "document"; source: { type: "base64"; media_type: "application/pdf"; data: string }; title: string }
  | { type: "document"; source: { type: "text"; media_type: "text/plain"; data: string }; title: string };

export function toBlocks(list: AttachmentIn[], l: AttachLimits): AttachBlock[] {
  if (list.length > l.max) throw new AttachmentError(`You can attach up to ${l.max} files to one message.`);
  return list.map((a) => {
    const name = cleanName(a.name);
    if (!l.types.includes(a.mediaType)) throw new AttachmentError(`${name}: this file type is not supported. Attach a photo (JPEG, PNG, GIF, WebP), a PDF, or a text file.`);
    if (TEXT_TYPES.includes(a.mediaType)) {
      if (a.data.length > l.textMaxChars) throw new AttachmentError(`${name} is too long. Text files can be up to ${l.textMaxChars.toLocaleString("en-US")} characters.`);
      if (a.data.includes("\u0000")) throw new AttachmentError(`${name} does not look like a text file.`);
      return { type: "document", source: { type: "text", media_type: "text/plain", data: a.data }, title: name };
    }
    if (a.data.length > l.maxMb * 1_000_000) throw new AttachmentError(`${name} is too large. Files can be up to ${l.maxMb} MB.`);
    if (a.data.length % 4 !== 0 || !BASE64.test(a.data)) throw new AttachmentError(`${name} could not be read. Try attaching it again.`);
    const head = Buffer.from(a.data.slice(0, 64), "base64");
    const real = sniff(head);
    if (real !== a.mediaType) throw new AttachmentError(`${name} is not the kind of file its name says. Attach a real photo or PDF.`);
    if (a.mediaType === "application/pdf") return { type: "document", source: { type: "base64", media_type: "application/pdf", data: a.data }, title: name };
    return { type: "image", source: { type: "base64", media_type: a.mediaType, data: a.data }, title: name };
  });
}

/** A block the user attached (top level of a user message, never inside a tool result). */
export const isAttachment = (b: any) => b && (b.type === "image" || b.type === "document");

/** One short line for an attachment, for readers that only want text (the ideas transcript, titles). */
export function attachmentNote(b: any): string {
  const kind = b.type === "image" ? "photo" : b.source?.media_type === "application/pdf" ? "PDF" : "file";
  return `[attached ${kind}: ${String(b.title ?? "untitled")}]`;
}

/** Keys sorted at every level, so content read back from jsonb compares equal to the content built. */
export function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable((v as any)[k])}`).join(",")}}`;
  return JSON.stringify(v);
}
