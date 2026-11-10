// How page content is handed to the model. Page text is data: it goes inside <page> tags, and a page
// cannot close the tag early.
export const fence = (s: string) => s.replace(/<\s*\/?\s*page/gi, m => m.replace('<', '&lt;'));

export function pageBlock(
  p: { url: string; title: string; text: string; truncated: boolean; selection: string },
  heading?: string
): string {
  const head = `<page url="${fence(p.url)}" title="${fence(p.title).replace(/"/g, "'")}">`;
  const parts = [heading, head, fence(p.text)];
  if (p.selection) parts.push(`\nSelected by the user: "${fence(p.selection)}"`);
  if (p.truncated)
    parts.push('\n(The page is longer; this is the first part. Use find or scroll for the rest.)');
  parts.push('</page>');
  return parts.filter(x => x !== undefined).join('\n');
}
