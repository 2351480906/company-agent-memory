ALTER TABLE memories ADD COLUMN content_hash TEXT
  CHECK(content_hash IS NULL OR (length(content_hash)=64 AND content_hash NOT GLOB '*[^a-f0-9]*'));
ALTER TABLE memories ADD COLUMN work_time TEXT;
CREATE TABLE memory_operations (
  company_id TEXT NOT NULL REFERENCES companies(company_id),
  principal_id TEXT NOT NULL,
  operation_id TEXT NOT NULL UNIQUE,
  payload_hash TEXT NOT NULL,
  receipt_json TEXT NOT NULL CHECK(json_valid(receipt_json)),
  file_json TEXT CHECK(file_json IS NULL OR json_valid(file_json)),
  base_hash TEXT,
  published INTEGER NOT NULL CHECK(published IN (0,1)),
  PRIMARY KEY(company_id,principal_id,operation_id)
) STRICT;
