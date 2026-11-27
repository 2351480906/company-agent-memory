-- Legacy NULL digests require Provider regeneration, never blind signing.
ALTER TABLE memory_embeddings ADD COLUMN vector_digest TEXT CHECK(vector_digest IS NULL OR (length(vector_digest)=64 AND vector_digest NOT GLOB '*[^a-f0-9]*'));
ALTER TABLE document_chunk_embeddings ADD COLUMN vector_digest TEXT CHECK(vector_digest IS NULL OR (length(vector_digest)=64 AND vector_digest NOT GLOB '*[^a-f0-9]*'));
