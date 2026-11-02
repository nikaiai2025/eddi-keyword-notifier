CREATE TABLE job_artifacts (
  token TEXT PRIMARY KEY NOT NULL,
  expires_at INTEGER NOT NULL,
  encoding TEXT NOT NULL CHECK (encoding IN ('text', 'base64')),
  payload TEXT NOT NULL
);
CREATE INDEX job_artifacts_expiry ON job_artifacts(expires_at);
