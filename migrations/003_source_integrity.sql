-- Nullable for old databases: populate only after verification against original bytes
-- and the original operation receipt; never blindly bless existing Chunk rows.
ALTER TABLE document_chunks ADD COLUMN chunk_hash TEXT
  CHECK(chunk_hash IS NULL OR (length(chunk_hash)=64 AND chunk_hash NOT GLOB '*[^a-f0-9]*'));
ALTER TABLE documents ADD COLUMN chunk_manifest_json TEXT
  CHECK(chunk_manifest_json IS NULL OR (json_valid(chunk_manifest_json) AND json_type(chunk_manifest_json)='array'));
