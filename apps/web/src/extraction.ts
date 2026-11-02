import { BoardError, normalizeThreadUrl, parseDatBatch, plainText, readBounded, splitDat, type Post, type ThreadRef } from "@eddi/board";
import type { ExtractInput, PostInput } from "./schemas";
import type { ServiceOptions } from "./service";
import { publicError } from "./errors";
import { expired, JobStore, JOB_TTL_SECONDS } from "./job-store";
import { boundedResult, MAX_RESPONSE_BYTES, postResponseBytes, responseBytes } from "./response-budget";

export const PARSE_POSTS = 100;
export const PARSE_CHARS = 16384;
const MAX_CANDIDATES = 200;
const POST_BITS = 12, THREAD_BITS = 5;
const POST_MASK = (1 << POST_BITS) - 1, THREAD_MASK = (1 << THREAD_BITS) - 1;
type Chunk = {start:number; count:number; key:string};
type StoredThread = ThreadRef & {title:string; postCount:number; fetchedAt:string; warnings:string[]; chunks:Chunk[]; repliesKey:string};
type CurrentThread = Omit<StoredThread,"repliesKey"> & {rawKey:string; offset:number; replies:number[][]; flags:number[]; relatedUrls:string[]; invalid:number; edges:number};
type Job = {
  mode:"extract"|"post"; signature:string; expiresAt:number; maxThreads:number; maxBytes:number;
  input:Pick<ExtractInput,"filters"|"minReactions"|"sort"|"related">; number?:number;
  phase:"fetching"|"parsing"|"ranking"|"results";
  queue:ThreadRef[]; seen:string[]; threads:StoredThread[]; current?:CurrentThread;
  skipped:{url:string; reason:string}[]; discoveredTruncated:boolean;
  sourceBytes:number; requests:number; rankKey?:string; totalMatches:number;
};
function signature(mode:Job["mode"], input:ExtractInput|PostInput) {
  const ref = normalizeThreadUrl(input.url);
  return mode === "post" ? JSON.stringify([mode,ref.id,(input as PostInput).number])
    : JSON.stringify([mode,ref.id,[...new Set((input as ExtractInput).filters)].sort(),(input as ExtractInput).minReactions,(input as ExtractInput).sort,(input as ExtractInput).related]);
}
function publicThread({id,url,title,postCount,fetchedAt,warnings}:StoredThread) { return {id,url,title,postCount,fetchedAt,warnings}; }

export class ExtractionJobs {
  private store:JobStore;
  constructor(private options:ServiceOptions) {
    this.store = options.store;
  }
  async checkStart() {
    if (this.options.allowStart && !await this.options.allowStart()) throw new BoardError("rate_limit", "新しい取得が集中しています。1分ほど待ってからお試しください。",429);
  }
  private async load(token:string):Promise<Job> {
    const state = await this.store.read<Job>(token);
    if (state.expiresAt <= Date.now()) throw expired();
    return state;
  }
  private async create(mode:Job["mode"], input:ExtractInput|PostInput):Promise<Job> {
    const ref = normalizeThreadUrl(input.url);
    await this.checkStart();
    const conditions = mode === "extract" ? input as ExtractInput : {filters:[],minReactions:1,sort:"number" as const,related:false};
    const maxThreads = conditions.related ? Math.min(30,Math.max(1,this.options.maxThreads)) : 1;
    return {mode,signature:signature(mode,input),expiresAt:Date.now()+JOB_TTL_SECONDS*1000,maxThreads,maxBytes:maxThreads*this.options.maxBytes,
      input:{filters:conditions.filters,minReactions:conditions.minReactions,sort:conditions.sort,related:conditions.related},
      number:mode === "post" ? (input as PostInput).number : undefined,
      phase:"fetching",queue:[ref],seen:[ref.id],threads:[],skipped:[],discoveredTruncated:false,sourceBytes:0,requests:0,totalMatches:0};
  }
  private verify(state:Job,mode:Job["mode"],input:ExtractInput|PostInput) {
    if (state.mode !== mode || state.signature !== signature(mode,input)) throw new BoardError("snapshot_changed", "取得条件が変わりました。最初から読み込み直してください。",409);
  }
  async extract(input:ExtractInput) {
    if (input.offset && !input.snapshot) throw new BoardError("snapshot_required", "ページ情報がありません。最初から読み込み直してください。",409);
    const token = input.snapshot;
    const state = token ? await this.load(token) : await this.create("extract",input);
    this.verify(state,"extract",input);
    if (state.phase === "results") return this.page(state,token!,input.offset,input.limit);
    await this.complete(state);
    const snapshot = await this.store.commit(state,state.expiresAt);
    return this.page(state,snapshot,input.offset,input.limit);
  }
  async post(input:PostInput) {
    if (input.snapshot) {
      const state = await this.load(input.snapshot);
      if (state.phase !== "results") throw new BoardError("not_ready", "取得が完了していません。",409);
      return this.detail(state,input.snapshot,input.url,input.number);
    }
    const state = await this.create("post",input);
    await this.complete(state);
    const snapshot = await this.store.commit(state,state.expiresAt);
    return this.detail(state,snapshot,input.url,input.number);
  }
  private async complete(state:Job) {
    const deadline = Date.now() + (this.options.deadlineMs ?? 45000);
    while (state.phase !== "results") {
      if (Date.now() >= deadline) throw new BoardError("timeout","取得が時間内に終わりませんでした。最初からやり直してください。",504);
      await this.advance(state);
    }
  }
  private async advance(state:Job) {
    try {
      if (state.phase === "fetching") await this.download(state);
      else if (state.phase === "parsing") await this.parse(state);
      else if (state.phase === "ranking") await this.rank(state);
    } catch (error) {
      const failure = publicError(error);
      if (!state.threads.length || ["session_expired","session_missing","storage_unavailable","upstream_error"].includes(failure.code)) throw failure;
      // A missing or malformed linked thread is a partial result, not a resumable failure.
      const url = state.current?.url;
      if (url) state.skipped.push({url,reason:failure.code});
      state.current = undefined;
      this.next(state);
    }
  }
  private next(state:Job) {
    if (state.threads.length >= state.maxThreads || !state.queue.length || state.sourceBytes >= state.maxBytes || state.requests >= (this.options.maxRequests ?? 45)) {
      for (const ref of state.queue) state.skipped.push({url:ref.url,reason:state.requests >= (this.options.maxRequests ?? 45) ? "request_limit" : state.sourceBytes >= state.maxBytes ? "size_limit" : "limit"});
      state.queue = []; state.phase = "results";
    } else state.phase = "fetching";
  }
  private async download(state:Job) {
    const ref = state.queue.shift()!;
    const rawCacheKey = new Request(`${this.options.origin}/__cache/raw-v1/${ref.id}`);
    const controller = new AbortController(), timer = setTimeout(()=>controller.abort(),this.options.timeoutMs??10000);
    try {
      let response = await this.options.cache?.match(rawCacheKey);
      const cached = !!response;
      let target = new URL(ref.datUrl);
      if (!response) {
        for (let redirects=0;redirects<4;redirects++) {
          if (state.requests >= (this.options.maxRequests ?? 45)) throw new BoardError("request_limit","外部取得回数の上限に達しました。",413);
          state.requests++;
          response = await this.options.fetcher(target.href,{redirect:"manual",signal:controller.signal,headers:{"User-Agent":"Monazilla/1.00 (eddi-reader)"}});
          if ([301,302,303,307,308].includes(response.status)) {
            await response.body?.cancel();
            const location = response.headers.get("Location");
            if (!location) throw new BoardError("redirect_limit","転送先を確認できませんでした。",502);
            target = new URL(location,target);
            if (target.protocol !== "https:" || target.hostname !== "bbs.eddibb.cc" || target.port || target.username || target.password ||
              !new RegExp(`^/liveedge/(?:dat|kako/\\d{4}/\\d{5})/${ref.id}\\.dat$`).test(target.pathname)) throw new BoardError("unsafe_redirect","対応していない転送先のため取得を停止しました。",502);
            response = undefined; continue;
          }
          break;
        }
      }
      if (!response) throw new BoardError("redirect_limit","転送回数の上限に達しました。",502);
      if (!response.ok) { await response.body?.cancel(); throw new BoardError("thread_unavailable",`スレッドを取得できませんでした（取得先 HTTP ${response.status}）。`,response.status===404?404:502); }
      const bytes = await readBounded(response,Math.min(this.options.maxBytes,state.maxBytes-state.sourceBytes));
      const fetchedAt = response.headers.get("X-Eddi-Fetched-At") ?? new Date().toISOString();
      state.sourceBytes += bytes.byteLength;
      const text = new TextDecoder("shift_jis").decode(bytes), lines = splitDat(text);
      const rawKey = this.store.stage(text,state.expiresAt);
      state.current = {...ref,title:plainText(lines[0].split("<>")[4]??"").slice(0,500)||`スレッド ${ref.id}`,
        postCount:lines.length,fetchedAt,warnings:[],chunks:[],rawKey,offset:0,replies:Array.from({length:lines.length},()=>[]),flags:[],relatedUrls:[],invalid:0,edges:0};
      state.phase = "parsing";
      if (!cached && this.options.cache) this.options.waitUntil(this.options.cache.put(rawCacheKey,new Response(bytes,{headers:{"Cache-Control":`public, max-age=${this.options.cacheSeconds}`,"X-Eddi-Fetched-At":fetchedAt}})).catch(()=>{}));
    } catch(error) {
      if (!state.threads.length) throw error;
      const failure = publicError(error);
      if (["storage_unavailable","session_expired","session_missing","upstream_error"].includes(failure.code)) throw failure;
      state.skipped.push({url:ref.url,reason:failure.code});
      this.next(state);
    } finally { clearTimeout(timer); }
  }
  private async parse(state:Job) {
    const thread = state.current!;
    const lines = splitDat(await this.store.text(thread.rawKey));
    const batch = parseDatBatch(lines,thread,thread.offset,PARSE_POSTS,PARSE_CHARS);
    thread.edges += batch.edges;
    if (thread.edges > 20000) throw new BoardError("reference_limit","参照数が上限を超えたため取得を停止しました。",413);
    for (const post of batch.posts) {
      thread.flags.push(post.unavailable ? 0 : 1 | (post.imageUrls.length?2:0) | (post.otherUrls.length?4:0));
      for (const n of post.references) thread.replies[n-1]?.push(post.number);
    }
    const known = new Set([...state.seen,...thread.relatedUrls.map(url=>normalizeThreadUrl(url).id)]);
    for (const url of state.input.related ? batch.relatedUrls : []) {
      const related = normalizeThreadUrl(url);
      if (known.has(related.id)) continue;
      if (known.size >= MAX_CANDIDATES) {state.discoveredTruncated=true;continue;}
      known.add(related.id);thread.relatedUrls.push(related.url);
    }
    const key = this.store.stageJson(batch.posts,state.expiresAt);
    thread.chunks.push({start:thread.offset+1,count:batch.posts.length,key});
    thread.invalid += batch.invalid;thread.offset=batch.next;
    if (thread.offset === thread.postCount) state.phase="ranking";
  }
  private async rank(state:Job) {
    const thread=state.current!, threadIndex=state.threads.length;
    const keys:number[]=[];
    const {filters,minReactions,sort}=state.input;
    for(let i=0;i<thread.postCount;i++) {
      const flags=thread.flags[i], reactions=thread.replies[i].length;
      if(!flags || (filters.length && !filters.some(f=>f==="popular"?reactions>=minReactions:f==="images"?!!(flags&2):!!(flags&4)))) continue;
      // Numeric keys sort natively and keep the global index below 300 KiB for 75,000 posts.
      const rank=sort==="reactions"?(2500-reactions)*2**(POST_BITS+THREAD_BITS):0;
      keys.push(rank+threadIndex*2**POST_BITS+i+1);
    }
    const previous=state.rankKey?new Uint32Array((await this.store.bytes(state.rankKey)).buffer):new Uint32Array();
    const merged=new Uint32Array(previous.length+keys.length);merged.set(previous);merged.set(keys,previous.length);merged.sort();
    state.rankKey=this.store.stage(merged,state.expiresAt);
    state.totalMatches=merged.length;
    const repliesKey=this.store.stageJson(thread.replies,state.expiresAt);
    state.threads.push({id:thread.id,url:thread.url,datUrl:thread.datUrl,title:thread.title,postCount:thread.postCount,fetchedAt:thread.fetchedAt,
      warnings:thread.invalid?[`${thread.invalid}件のレスを解析できないため、反応数は取得できたレスからの集計です。`]:[],chunks:thread.chunks,repliesKey});
    if(state.input.related) for(const url of thread.relatedUrls) {
      const related=normalizeThreadUrl(url);
      if(!state.seen.includes(related.id)){state.seen.push(related.id);state.queue.push(related);}
    }
    state.current=undefined;this.next(state);
  }
  private reader(state:Job) {
    const pending=new Map<string,Promise<unknown>>();
    const read=<T>(key:string):Promise<T>=>{
      if(!pending.has(key))pending.set(key,this.store.read<T>(key));
      return pending.get(key) as Promise<T>;
    };
    return async(threadIndex:number,number:number)=>{
      const thread=state.threads[threadIndex];
      const chunk=thread?.chunks.find(c=>number>=c.start && number<c.start+c.count);
      if(!thread || !chunk)throw new BoardError("post_unavailable","指定されたレスを取得できませんでした。",404);
      const [posts,replies]=await Promise.all([read<Post[]>(chunk.key),read<number[][]>(thread.repliesKey)]);
      const post=posts[number-chunk.start];
      if(!post || post.unavailable)throw new BoardError("post_unavailable","指定されたレスを取得できませんでした。",404);
      const replyNumbers=replies[number-1];
      return {...post,replyNumbers,reactionCount:replyNumbers.length,threadId:thread.id,threadUrl:thread.url,threadTitle:thread.title,threadIndex,url:`${thread.url}/${number}`};
    };
  }
  private async page(state:Job,snapshot:string,offset:number,limit:number) {
    const all=state.rankKey?new Uint32Array((await this.store.bytes(state.rankKey)).buffer):new Uint32Array();
    const selected=all.slice(offset,offset+limit), read=this.reader(state);
    const posts:Awaited<ReturnType<typeof read>>[]=[];
    const result={status:"complete" as const,posts,totalMatches:state.totalMatches,snapshot,expiresAt:new Date(state.expiresAt).toISOString(),nextOffset:offset+selected.length as number|null,
      threads:state.threads.map(publicThread),partial:!!(state.skipped.length||state.discoveredTruncated||state.threads.some(t=>t.warnings.length)),skipped:state.skipped,discoveredTruncated:state.discoveredTruncated,
      limits:{maxThreads:state.maxThreads,maxBytes:state.maxBytes,maxThreadBytes:this.options.maxBytes,maxRequests:this.options.maxRequests??45,responseBytes:MAX_RESPONSE_BYTES},usage:{sourceBytes:state.sourceBytes,requests:state.requests}};
    let size=responseBytes(result);
    // Read a few posts at a time; stop before exceeding the complete MCP envelope.
    for(let i=0;i<selected.length;i+=2) {
      const batch=await Promise.all([...selected.slice(i,i+2)].map(key=>read((key>>>POST_BITS)&THREAD_MASK,key&POST_MASK)));
      for(const post of batch) {
        const bytes=postResponseBytes(post);
        if(size+bytes>MAX_RESPONSE_BYTES) {
          if(!posts.length)throw new BoardError("response_size_limit","1件のレスが応答サイズの上限を超えています。元のスレッドで確認してください。",413);
          result.nextOffset=offset+posts.length;return boundedResult(result);
        }
        posts.push(post);size+=bytes;
      }
    }
    result.nextOffset=offset+posts.length<all.length?offset+posts.length:null;
    return boundedResult(result);
  }
  private async detail(state:Job,snapshot:string,url:string,number:number) {
    const ref=normalizeThreadUrl(url), index=state.threads.findIndex(t=>t.id===ref.id);
    const post=await this.reader(state)(index,number), thread=state.threads[index];
    return boundedResult({status:"complete" as const,...post,snapshot,expiresAt:new Date(state.expiresAt).toISOString(),fetchedAt:thread.fetchedAt,warnings:thread.warnings});
  }
}
