-- Keep published v004 history immutable. Old unpublished rows require explicit audit.
ALTER TABLE memory_operations ADD COLUMN intent_json TEXT
  CHECK(intent_json IS NULL OR json_valid(intent_json));
ALTER TABLE memory_operations ADD COLUMN prepared_at TEXT;
ALTER TABLE memory_operations ADD COLUMN publication_scheme TEXT NOT NULL DEFAULT 'legacy_v004'
  CHECK(publication_scheme IN ('legacy_v004','final_section_v1'));
