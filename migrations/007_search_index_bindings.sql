ALTER TABLE memory_embeddings ADD COLUMN company_id TEXT;
ALTER TABLE memory_embeddings ADD COLUMN memory_version INTEGER CHECK(memory_version IS NULL OR memory_version > 0);
ALTER TABLE memory_embeddings ADD COLUMN content_hash TEXT
  CHECK(content_hash IS NULL OR (length(content_hash)=64 AND content_hash NOT GLOB '*[^a-f0-9]*'));
ALTER TABLE memory_embeddings ADD COLUMN recipe_version TEXT;
ALTER TABLE memory_embeddings ADD COLUMN model_revision TEXT;
ALTER TABLE memory_embeddings ADD COLUMN runtime_config TEXT;

ALTER TABLE document_chunk_embeddings ADD COLUMN company_id TEXT;
ALTER TABLE document_chunk_embeddings ADD COLUMN document_id TEXT;
ALTER TABLE document_chunk_embeddings ADD COLUMN chunk_index INTEGER CHECK(chunk_index IS NULL OR chunk_index >= 0);
ALTER TABLE document_chunk_embeddings ADD COLUMN chunk_hash TEXT
  CHECK(chunk_hash IS NULL OR (length(chunk_hash)=64 AND chunk_hash NOT GLOB '*[^a-f0-9]*'));
ALTER TABLE document_chunk_embeddings ADD COLUMN recipe_version TEXT;
ALTER TABLE document_chunk_embeddings ADD COLUMN model_revision TEXT;
ALTER TABLE document_chunk_embeddings ADD COLUMN runtime_config TEXT;

ALTER TABLE memory_fts RENAME TO legacy_memory_fts;
ALTER TABLE document_fts RENAME TO legacy_document_fts;

CREATE VIRTUAL TABLE memory_fts USING fts5(
  company_id UNINDEXED,
  memory_id UNINDEXED,
  memory_version UNINDEXED,
  content_hash UNINDEXED,
  input_hash UNINDEXED,
  recipe_version UNINDEXED,
  title,
  topic_label,
  body
);

CREATE VIRTUAL TABLE document_fts USING fts5(
  company_id UNINDEXED,
  document_id UNINDEXED,
  chunk_id UNINDEXED,
  chunk_index UNINDEXED,
  chunk_hash UNINDEXED,
  input_hash UNINDEXED,
  recipe_version UNINDEXED,
  page_start UNINDEXED,
  section,
  content
);
