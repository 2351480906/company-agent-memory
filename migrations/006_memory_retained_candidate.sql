-- Preserve the actual verified target while the next unpublished candidate is prepared.
ALTER TABLE memory_operations ADD COLUMN retained_candidate_hash TEXT
  CHECK(retained_candidate_hash IS NULL OR
    (length(retained_candidate_hash)=64 AND retained_candidate_hash NOT GLOB '*[^a-f0-9]*'));
