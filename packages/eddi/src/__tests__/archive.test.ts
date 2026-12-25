import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { saveTitles, searchTitles, ARCHIVE_DAYS } from "../archive";
let sqlite: DatabaseSync;
let db: D1Database;
const now = 1793664000;
function entry(id: number, title: string) { return {threadNumber:String(id),title,resCount:1}; }
beforeEach(() => {
  sqlite = new DatabaseSync(":memory:"); sqlite.exec(readFileSync(new URL("../../../../migrations/0001_titles.sql",import.meta.url),"utf8"));
  function statement(sql: string, params: (string|number|null)[] = []) {
    return {bind:(...values: (string|number|null)[])=>statement(sql,values),run:async()=>sqlite.prepare(sql).run(...params),all:async()=>({results:sqlite.prepare(sql).all(...params)}),first:async()=>sqlite.prepare(sql).get(...params) ?? null};
  }
  db = {prepare:statement,batch:async(statements: ReturnType<typeof statement>[])=>{sqlite.exec("BEGIN");try{const out=[];for(const s of statements)out.push(await s.run());sqlite.exec("COMMIT");return out;}catch(e){sqlite.exec("ROLLBACK");throw e;}}} as unknown as D1Database;
});
afterEach(()=>sqlite.close());
describe("title archive using real SQLite + FTS5", () => {
  it("saves every title once, searches Japanese and NFKC text, and preserves first collection", async () => {
    const entries = [entry(now-1,"野球実況スレ"),entry(now-2,"ＡＢＣゲーム"),entry(now-3,"サッカー実況")];
    await saveTitles(db,entries,now); await saveTitles(db,entries,now+300);
    expect((await searchTitles(db,"実況スレ",undefined,now)).items).toHaveLength(1);
    expect((await searchTitles(db,"abc",undefined,now)).items[0].title).toBe("ＡＢＣゲーム");
    const result = await searchTitles(db,"実況",undefined,now); expect(result.items).toHaveLength(2); expect(result.archive?.stored_count).toBe(3); expect(result.archive?.collection_started_at).toBe(now); expect(result.archive?.last_collected_at).toBe(now+300);
  });
  it("paginates three-character matches without duplicates", async () => {
    await saveTitles(db,Array.from({length:25},(_,i)=>entry(now-i-1,"テストタイトル")),now);
    const first=await searchTitles(db,"テスト",undefined,now); const second=await searchTitles(db,"テスト",first.nextCursor!,now);
    expect(first.items).toHaveLength(20); expect(second.items).toHaveLength(5); expect(new Set([...first.items,...second.items].map(t=>t.id)).size).toBe(25); expect(second.nextCursor).toBe(null);
  });
  it("continues short searches even if the first bounded scan has zero hits", async () => {
    await saveTitles(db,Array.from({length:505},(_,i)=>entry(now-i-1,i===504?"猫":"その他")),now);
    const first=await searchTitles(db,"猫",undefined,now); expect(first.items).toHaveLength(0); expect(first.nextCursor).not.toBeNull();
    expect((await searchTitles(db,"猫",first.nextCursor!,now)).items).toHaveLength(1);
  });
  it("expires titles and their FTS entries and rejects future or already expired IDs", async () => {
    await saveTitles(db,[entry(now-1,"古いテスト")],now);
    const later=now+(ARCHIVE_DAYS+1)*86400;
    await saveTitles(db,[entry(now-1,"古いテスト"),entry(later+301,"未来テスト"),entry(later-1,"新規テスト")],later);
    const result=await searchTitles(db,"テスト",undefined,later); expect(result.items.map(t=>t.title)).toEqual(["新規テスト"]); expect(result.archive?.stored_count).toBe(1);
  });
  it("evicts the oldest titles and their FTS entries when the row limit is exceeded", async () => {
    await saveTitles(db,[entry(now-5,"テスト5"),entry(now-4,"テスト4"),entry(now-3,"テスト3")],now,3);
    await saveTitles(db,[entry(now-2,"テスト2"),entry(now-1,"テスト1")],now+300,3);
    const result=await searchTitles(db,"テスト",undefined,now+300,3);
    expect(result.items.map(t=>t.title)).toEqual(["テスト1","テスト2","テスト3"]); expect(result.archive?.stored_count).toBe(3); expect(result.capacityReached).toBe(true);
    expect(()=>sqlite.exec("INSERT INTO title_fts(title_fts) VALUES('integrity-check')")).not.toThrow();
  });
  it("bounds eviction to 200 rows per run and catches up on the next run", async () => {
    await saveTitles(db,Array.from({length:205},(_,i)=>entry(now-i-1,"一括")),now,3);
    expect((await searchTitles(db,"一括",undefined,now,3)).archive?.stored_count).toBe(5);
    await saveTitles(db,[],now+300,3);
    const result=await searchTitles(db,"一括",undefined,now+300,3); expect(result.archive?.stored_count).toBe(3); expect(result.items.map(t=>Number(t.id))).toEqual([now-1,now-2,now-3]);
  });
});
