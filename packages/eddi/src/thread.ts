import { decodeHtmlEntities } from "./subject-txt";

export class BoardError extends Error {
  constructor(public code: string, message: string, public status = 400) { super(message); }
}
export interface ThreadRef { id: string; url: string; datUrl: string }
export function normalizeThreadUrl(input: string): ThreadRef {
  let u: URL;
  try { u = new URL(input); } catch { throw new BoardError("invalid_url", "スレッドURLを確認してください。"); }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password || (u.port && u.port !== "443")) {
    throw new BoardError("invalid_url", "対応していないURLです。");
  }
  let match: RegExpMatchArray | null = null;
  const suffix = "(?:/(?:l\\d+|\\d+(?:-\\d*)?)?)?/?$";
  if (u.hostname === "bbs.eddibb.cc") {
    match = u.pathname.match(new RegExp("^/(?:test/read\\.cgi/)?liveedge/(\\d{9,12})" + suffix))
      ?? u.pathname.match(/^\/liveedge\/dat\/(\d{9,12})\.dat$/);
  } else if (u.hostname === "www.kyodemo.net" || u.hostname === "kyodemo.net") {
    match = u.pathname.match(/^\/sdemo\/r\/e_e_liveedge\/(\d{9,12})(?:\/(?:n?\d+(?:-\d*)?|l\d+)?)?\/?$/);
  }
  if (!match) throw new BoardError("unsupported_url", "エッヂ（liveedge）のスレッドURLを指定してください。");
  const id = match[1];
  return { id, url: `https://bbs.eddibb.cc/liveedge/${id}`, datUrl: `https://bbs.eddibb.cc/liveedge/dat/${id}.dat` };
}

export function plainText(html: string): string {
  const text = html.includes("<") ? html.replace(/<br\s*\/?\s*>/gi, "\n").replace(/<[^>]*>/g, "") : html;
  return (text.includes("&") ? decodeHtmlEntities(text) : text).trim();
}
function navigableUrl(raw: string): string | null {
  try {
    const url = new URL(raw.startsWith("ttp") ? `h${raw}` : raw);
    if (/^https?:$/.test(url.protocol) && !url.username && !url.password && !url.port && url.href.length <= 2048) return url.href;
  } catch { /* malformed links are not navigable */ }
  return null;
}
function trimUrlPunctuation(raw: string): string {
  const pairs: Record<string, string> = { ")": "(", "]": "[", "}": "{", "）": "（" };
  const counts = new Map<string, number>();
  for (const char of raw) counts.set(char, (counts.get(char) ?? 0) + 1);
  let end = raw.length;
  while (end) {
    const last = raw[end - 1];
    if (/[、。，．！？!]/u.test(last)) { end--; continue; }
    const open = pairs[last];
    if (!open || (counts.get(last) ?? 0) <= (counts.get(open) ?? 0)) break;
    counts.set(last, counts.get(last)! - 1); end--;
  }
  return raw.slice(0, end);
}
export function extractUrls(text: string): string[] {
  const urls = new Set<string>();
  for (const m of text.matchAll(/(?:https?:\/\/|ttps?:\/\/)[^\s<>"'「」『』【】]+/gi)) {
    const url = navigableUrl(trimUrlPunctuation(m[0]));
    if (url) urls.add(url);
  }
  return [...urls];
}
export function isImageUrl(url: string): boolean {
  const u = new URL(url);
  return /\.(?:jpe?g|png|gif|webp|avif|bmp)(?:$)/i.test(u.pathname)
    || (u.hostname === "pbs.twimg.com" && u.pathname.startsWith("/media/") && /^(?:jpg|png|webp)$/.test(u.searchParams.get("format") ?? ""));
}
export interface Post {
  number: number; name: string; date: string; id: string; body: string;
  imageUrls: string[]; otherUrls: string[]; references: number[]; replyNumbers: number[];
  reactionCount: number; unavailable: boolean;
}
export interface ThreadData extends ThreadRef {
  title: string; posts: Post[]; relatedUrls: string[]; fetchedAt: string;
  sourceBytes: number; warnings: string[];
}

export function splitDat(text: string): string[] {
  const lines = text.replace(/\r\n/g, "\n").replace(/\n+$/, "").split("\n");
  if (!lines[0]?.includes("<>") || lines.length > 2500) throw new BoardError("invalid_dat", "本文データを解析できませんでした。", 502);
  return lines;
}

// Parsing can be resumed between HTTP requests; reply counts are finalized after all rows are parsed.
export function parseDatBatch(lines: string[], ref: ThreadRef, start = 0, maxPosts = lines.length, maxChars = Infinity) {
  const related = new Set<string>();
  const posts: Post[] = [];
  const lineCount = lines.length;
  let invalid = 0, edges = 0, chars = 0, next = start;
  while (next < lineCount && posts.length < maxPosts) {
    const index = next, line = lines[index];
    if (posts.length && chars + line.length > maxChars) break;
    if (Number.isFinite(maxChars) && line.length > 16384) throw new BoardError("size_limit", "長すぎるレスを含むため取得を停止しました。元のスレッドで確認してください。", 413);
    chars += line.length;
    next++;
    const fields = line.split("<>");
    const unavailable = fields.length !== 5;
    if (unavailable) invalid++;
    const body = unavailable ? "このレスは解析できませんでした。" : plainText(fields[3]);
    if (body.length > 32768) throw new BoardError("size_limit", "長すぎるレスを含むため取得を停止しました。", 413);
    const urls = new Set(extractUrls(body));
    for (const match of fields[3]?.matchAll(/href\s*=\s*(["'])(.*?)\1/gi) ?? []) {
      const url = navigableUrl(decodeHtmlEntities(match[2]));
      if (url) urls.add(url);
    }
    const imageUrls: string[] = []; const otherUrls: string[] = [];
    for (const url of urls) {
      (isImageUrl(url) ? imageUrls : otherUrls).push(url);
      if (/^https?:\/\/(?:bbs\.eddibb\.cc|(?:www\.)?kyodemo\.net)\//i.test(url)) {
        try { const target = normalizeThreadUrl(url); if (target.id !== ref.id) related.add(target.url); } catch { /* non-thread link */ }
      }
    }
    const refs = new Set<number>();
    for (const m of body.matchAll(/>>\s*(\d{1,5})(?:\s*[-－]\s*(\d{1,5}))?/g)) {
      const start = Number(m[1]); const end = Math.min(Number(m[2] ?? start), lineCount);
      for (let n = Math.max(1, start); n <= end; n++) {
        if (n !== index + 1) refs.add(n);
        if (++edges > 20000) throw new BoardError("reference_limit", "参照数が上限を超えたため取得を停止しました。", 413);
      }
    }
    const dateId = unavailable ? "" : plainText(fields[2]);
    posts.push({
      number: index + 1, name: unavailable ? "" : plainText(fields[0]).slice(0,256),
      date: dateId.replace(/\s+ID:.*$/, "").slice(0,256), id: (dateId.match(/\bID:([^\s]+)/)?.[1] ?? "").slice(0,256),
      body, imageUrls, otherUrls,
      references: [...refs], replyNumbers: [], reactionCount: 0, unavailable,
    });
  }
  return { posts, next, invalid, edges, relatedUrls: [...related] };
}

export function parseDat(text: string, ref: ThreadRef, sourceBytes: number, fetchedAt = new Date().toISOString()): ThreadData {
  const lines = splitDat(text);
  const {posts, relatedUrls, invalid} = parseDatBatch(lines, ref);
  for (const post of posts) for (const target of post.references) posts[target - 1]?.replyNumbers.push(post.number);
  for (const post of posts) post.reactionCount = post.replyNumbers.length;
  return { ...ref, title: plainText(lines[0].split("<>")[4] ?? "").slice(0,500) || `スレッド ${ref.id}`, posts,
    relatedUrls, sourceBytes, fetchedAt,
    warnings: invalid ? [`${invalid}件のレスを解析できないため、反応数は取得できたレスからの集計です。`] : [] };
}

export type Filter = "popular" | "images" | "links";
export function matchesPost(post: Post, filters: Filter[], minReactions: number): boolean {
  return !post.unavailable && (filters.length === 0 || filters.some(f =>
    f === "popular" ? post.reactionCount >= minReactions : f === "images" ? post.imageUrls.length > 0 : post.otherUrls.length > 0));
}

export async function readBounded(response: Response, maxBytes: number): Promise<Uint8Array> {
  if (!response.body) throw new BoardError("empty_response", "取得先から本文が返されませんでした。", 502);
  const reader = response.body.getReader(); const parts: Uint8Array[] = []; let size = 0;
  try {
    for (;;) {
      const next = await reader.read(); if (next.done) break;
      size += next.value.byteLength;
      if (size > maxBytes) { await reader.cancel(); throw new BoardError("size_limit", "取得サイズの上限に達しました。", 413); }
      parts.push(next.value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const part of parts) { bytes.set(part, offset); offset += part.byteLength; }
  return bytes;
}
