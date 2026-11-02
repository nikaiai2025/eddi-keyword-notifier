import { BoardError, parseSubjectTxt, readBounded, searchTitles } from "@eddi/board";
import type { ExtractInput, PostInput, SearchInput } from "./schemas";
import { boundedResult } from "./response-budget";
import { ExtractionJobs } from "./extraction";
import { publicError } from "./errors";
import type { JobStore } from "./job-store";
export { publicError } from "./errors";

export interface ServiceOptions {
  fetcher: typeof fetch;
  archive: D1Database;
  store: JobStore;
  cache?: Cache;
  waitUntil: (promise: Promise<unknown>) => void;
  origin: string;
  maxThreads: number;
  maxBytes: number;
  cacheSeconds: number;
  timeoutMs?: number;
  allowStart?: () => Promise<boolean>;
  maxRequests?: number;
  deadlineMs?: number;
}
export class BoardService {
  constructor(private options: ServiceOptions) {}
  extract(input: ExtractInput) { return new ExtractionJobs(this.options).extract(input); }
  getPost(input: PostInput) { return new ExtractionJobs(this.options).post(input); }

  async search(input: SearchInput) {
    await new ExtractionJobs(this.options).checkStart();
    if (input.scope === "archive") return boundedResult(await searchTitles(this.options.archive, input.keyword, input.before));
    const key = new Request(`${this.options.origin}/__cache/v1/subject`);
    let cached = await this.options.cache?.match(key);
    let bytes: Uint8Array;
    if (cached) bytes = await readBounded(cached, 256 * 1024);
    else {
      const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), this.options.timeoutMs ?? 10000);
      try {
        const response = await this.options.fetcher("https://bbs.eddibb.cc/liveedge/subject.txt", { signal: controller.signal, redirect: "manual" });
        if (!response.ok) { await response.body?.cancel(); throw new BoardError("upstream_error", "現在のスレッド一覧を取得できませんでした。", 502); }
        bytes = await readBounded(response, 256 * 1024);
      } catch (error) { throw publicError(error); } finally { clearTimeout(timer); }
      if (this.options.cache) this.options.waitUntil(this.options.cache.put(key, new Response(bytes, {headers:{"Cache-Control":"public, max-age=60"}})).catch(() => {}));
    }
    const q = input.keyword.normalize("NFKC").toLowerCase();
    const entries = parseSubjectTxt(new TextDecoder("shift_jis").decode(bytes)).filter(e => /^\d{9,12}$/.test(e.threadNumber) && e.title.normalize("NFKC").toLowerCase().includes(q) && (!input.before || Number(e.threadNumber) < input.before)).sort((a,b) => Number(b.threadNumber) - Number(a.threadNumber));
    const items = entries.slice(0,20).map(e => ({ id:e.threadNumber,title:e.title,url:`https://bbs.eddibb.cc/liveedge/${e.threadNumber}`,resCount:e.resCount }));
    return boundedResult({ items, nextCursor: entries.length > 20 ? Number(items.at(-1)!.id) : null, scannedWindow: false, archive: null });
  }
}
