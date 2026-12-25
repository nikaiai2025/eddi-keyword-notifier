import type { SubjectEntry } from "./subject-txt";
import { BoardError } from "./thread";

export const ARCHIVE_DAYS = 90;
// 12月26日実測で索引込み約405バイト/件。100万件でD1無料枠の500MB/DBに収まる。
export const ARCHIVE_MAX_ROWS = 1000000;
const DELETE_BATCH = 200;
async function deleteOldest(db: D1Database, limit: number, before = Number.MAX_SAFE_INTEGER): Promise<void> {
  await db.prepare("DELETE FROM threads WHERE id IN (SELECT id FROM threads WHERE created_at < ? ORDER BY created_at LIMIT ?)").bind(before, limit).run();
}
export async function saveTitles(db: D1Database, entries: SubjectEntry[], now = Math.floor(Date.now() / 1000), maxRows = ARCHIVE_MAX_ROWS): Promise<void> {
  const cutoff = now - ARCHIVE_DAYS * 86400;
  await deleteOldest(db, DELETE_BATCH, cutoff);
  for (let offset = 0; offset < entries.length; offset += 40) {
    const statements = entries.slice(offset, offset + 40).filter(e => /^\d{9,12}$/.test(e.threadNumber) && Number(e.threadNumber) <= now + 300).map(e => {
      const id = Number(e.threadNumber); const title = e.title.slice(0, 500);
      return db.prepare("INSERT INTO threads (id,title,search_title,created_at,first_seen_at) SELECT ?,?,?,?,? WHERE ? >= ? ON CONFLICT(id) DO NOTHING")
        .bind(id, title, title.normalize("NFKC").toLowerCase(), id, now, id, cutoff);
    });
    if (statements.length) await db.batch(statements);
  }
  // 上限超過分は古い順に削除し、新しいタイトルを常に検索できるようにする。
  const state = await db.prepare("SELECT stored_count FROM archive_state WHERE id=1").first<{ stored_count: number }>();
  const overflow = Math.min(DELETE_BATCH, (state?.stored_count ?? 0) - maxRows);
  if (overflow > 0) await deleteOldest(db, overflow);
  await db.prepare("UPDATE archive_state SET collection_started_at=COALESCE(collection_started_at,?), last_collected_at=? WHERE id=1").bind(now, now).run();
}
interface TitleRow { id: number; title: string; created_at: number }
export async function searchTitles(db: D1Database, keyword: string, before?: number, now = Math.floor(Date.now() / 1000), maxRows = ARCHIVE_MAX_ROWS) {
  const q = keyword.normalize("NFKC").toLowerCase().trim();
  if (!q || [...q].length > 60) throw new BoardError("invalid_keyword", "キーワードは1〜60文字で入力してください。");
  const cutoff = now - ARCHIVE_DAYS * 86400;
  const cursor = before ?? now + 1;
  let rows: TitleRow[]; let nextCursor: number | null;
  const short = [...q].length < 3;
  if (short) {
    // Short Japanese terms cannot use the trigram index. Bound each scan and expose continuation.
    const scan = await db.prepare("SELECT id,title,created_at,search_title FROM threads WHERE created_at >= ? AND id < ? ORDER BY id DESC LIMIT 500")
      .bind(cutoff, cursor).all<TitleRow & { search_title: string }>();
    const matched = scan.results.filter(r => r.search_title.includes(q));
    rows = matched.slice(0, 20);
    nextCursor = matched.length > 20 ? rows.at(-1)!.id : scan.results.length === 500 ? scan.results.at(-1)!.id : null;
  } else {
    const result = await db.prepare("SELECT t.id,t.title,t.created_at FROM title_fts JOIN threads t ON t.id=title_fts.rowid WHERE title_fts MATCH ? AND t.created_at >= ? AND t.id < ? ORDER BY t.id DESC LIMIT 21")
      .bind('"' + q.replace(/"/g, '""') + '"', cutoff, cursor).all<TitleRow>();
    rows = result.results.slice(0, 20); nextCursor = result.results.length > 20 ? rows.at(-1)!.id : null;
  }
  const state = await db.prepare("SELECT stored_count,collection_started_at,last_collected_at FROM archive_state WHERE id=1").first<{stored_count: number; collection_started_at: number | null; last_collected_at: number | null}>();
  return { items: rows.map(r => ({ id: String(r.id), title: r.title, url: `https://bbs.eddibb.cc/liveedge/${r.id}`, createdAt: new Date(r.created_at * 1000).toISOString() })),
    nextCursor, scannedWindow: short, retentionDays: ARCHIVE_DAYS, capacityReached: (state?.stored_count ?? 0) >= maxRows, archive: state };
}
