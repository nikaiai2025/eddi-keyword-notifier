CREATE TABLE archive_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  stored_count INTEGER NOT NULL DEFAULT 0,
  collection_started_at INTEGER,
  last_collected_at INTEGER
);
INSERT INTO archive_state (id) VALUES (1);

CREATE TABLE threads (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  search_title TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  first_seen_at INTEGER NOT NULL
);
CREATE INDEX threads_created ON threads(created_at);
CREATE VIRTUAL TABLE title_fts USING fts5(search_title, content='threads', content_rowid='id', tokenize='trigram');
CREATE TRIGGER threads_insert AFTER INSERT ON threads BEGIN
  INSERT INTO title_fts(rowid, search_title) VALUES (new.id, new.search_title);
  UPDATE archive_state SET stored_count = stored_count + 1 WHERE id = 1;
END;
CREATE TRIGGER threads_delete AFTER DELETE ON threads BEGIN
  INSERT INTO title_fts(title_fts, rowid, search_title) VALUES ('delete', old.id, old.search_title);
  UPDATE archive_state SET stored_count = stored_count - 1 WHERE id = 1;
END;
