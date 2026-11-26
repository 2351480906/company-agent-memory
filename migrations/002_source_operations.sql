-- Engineering log: idempotent source operations and recoverable file materialization.
CREATE TABLE source_operations (
  company_id TEXT NOT NULL REFERENCES companies(company_id),
  principal_id TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('document','context')),
  payload_hash TEXT NOT NULL,
  result_json TEXT NOT NULL CHECK(json_valid(result_json)),
  files_json TEXT CHECK(files_json IS NULL OR (json_valid(files_json) AND json_type(files_json)='array')),
  PRIMARY KEY(company_id,principal_id,operation_id)
) STRICT;
