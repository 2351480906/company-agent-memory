-- Storage foundation. All writes must additionally pass the frozen domain schemas.
CREATE TABLE companies (
  company_id TEXT PRIMARY KEY,
  company_name TEXT NOT NULL,
  aliases_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(aliases_json) AND json_type(aliases_json)='array'),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE documents (
  document_id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(company_id),
  filename TEXT NOT NULL,
  document_type TEXT NOT NULL CHECK(document_type IN ('annual_report','prospectus','inquiry_letter','company_reply','disclosure_material','review_material','research_report','basic_info','other')),
  published_at TEXT,
  report_period TEXT,
  original_path TEXT NOT NULL,
  parsed_path TEXT,
  file_sha256 TEXT CHECK(file_sha256 IS NULL OR (length(file_sha256)=64 AND file_sha256 NOT GLOB '*[^a-f0-9]*')),
  parse_status TEXT NOT NULL DEFAULT 'pending' CHECK(parse_status IN ('pending','completed','failed')),
  parse_error TEXT,
  parser_version TEXT,
  uploaded_at TEXT NOT NULL,
  parsed_at TEXT,
  CHECK((parse_status='failed' AND parse_error IS NOT NULL) OR (parse_status<>'failed' AND parse_error IS NULL))
) STRICT;

CREATE TABLE document_chunks (
  chunk_id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(document_id),
  chunk_index INTEGER NOT NULL CHECK(chunk_index>=0),
  content TEXT NOT NULL,
  page_start INTEGER CHECK(page_start>0),
  page_end INTEGER CHECK(page_end>0),
  section TEXT,
  UNIQUE(document_id,chunk_index),
  CHECK(page_start IS NULL OR page_end IS NULL OR page_end>=page_start)
) STRICT;

CREATE TABLE contexts (
  context_id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(company_id),
  session_id TEXT NOT NULL,
  source_type TEXT NOT NULL CHECK(source_type IN ('real_conversation','synthetic_conversation','research_record')),
  file_path TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  content_hash TEXT NOT NULL CHECK(length(content_hash)=64 AND content_hash NOT GLOB '*[^a-f0-9]*')
) STRICT;

CREATE TABLE memories (
  memory_id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(company_id),
  memory_category TEXT NOT NULL,
  memory_type TEXT NOT NULL,
  topic_key TEXT NOT NULL,
  title TEXT NOT NULL,
  subject_key TEXT,
  file_path TEXT NOT NULL UNIQUE,
  lifecycle_status TEXT NOT NULL DEFAULT 'active' CHECK(lifecycle_status IN ('active','invalidated')),
  verification_status TEXT NOT NULL DEFAULT 'unverified' CHECK(verification_status IN ('unverified','pending','verified','disputed')),
  risk_status TEXT CHECK(risk_status IN ('identified','under_review','resolved','not_substantiated')),
  tracking_status TEXT CHECK(tracking_status IN ('pending','in_progress','waiting','monitoring','completed','terminated','unknown')),
  status_as_of TEXT,
  event_time TEXT,
  report_periods_json TEXT CHECK(report_periods_json IS NULL OR (json_valid(report_periods_json) AND json_type(report_periods_json)='array')),
  effective_from TEXT,
  effective_to TEXT,
  source_refs_json TEXT NOT NULL CHECK(json_valid(source_refs_json) AND json_type(source_refs_json)='array' AND json_array_length(source_refs_json)>0),
  related_memory_ids_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(related_memory_ids_json) AND json_type(related_memory_ids_json)='array'),
  version INTEGER NOT NULL DEFAULT 1 CHECK(version>0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(company_id,memory_id),
  CHECK(risk_status IS NULL OR memory_type='risk'),
  CHECK(tracking_status IS NULL OR memory_category='tracking_issue'),
  CHECK((tracking_status IS NULL AND status_as_of IS NULL) OR (tracking_status IS NOT NULL AND status_as_of IS NOT NULL)),
  CHECK(event_time IS NULL OR memory_category='major_event'),
  CHECK((effective_from IS NULL AND effective_to IS NULL) OR memory_category='company_profile'),
  CHECK(
    (memory_category='company_profile' AND memory_type='company_fact' AND topic_key IN ('identity','ownership','main_business','products_services','business_model','industry_position','business_partners','competitive_advantage','organization','strategy')) OR
    (memory_category='financial_characteristics' AND memory_type='company_fact' AND topic_key IN ('revenue_performance','revenue_composition','profitability','cash_flow','financial_health','operating_efficiency','concentration_dependence','rd_investment')) OR
    (memory_category='major_event' AND memory_type='event' AND topic_key IN ('ownership_control_change','major_restructuring','business_strategy_change','capital_market_event','financial_accounting_event','regulatory_legal_event','governance_personnel_event','operation_safety_event','major_contract_project','other_material_event')) OR
    (memory_category='tracking_issue' AND memory_type IN ('regulatory_issue','risk') AND topic_key IN ('regulatory_attention','financial_accounting_followup','business_operation_followup','legal_compliance_followup','commitment_rectification','major_project_followup','other_tracking')) OR
    (memory_category='review_record' AND memory_type='review_record' AND topic_key IN ('review_opinion','review_activity','verification_result','review_conclusion','human_feedback','followup_action'))
  )
) STRICT;

CREATE TABLE memory_events (
  event_id TEXT PRIMARY KEY,
  operation_id TEXT NOT NULL UNIQUE,
  company_id TEXT NOT NULL,
  memory_id TEXT NOT NULL,
  action TEXT NOT NULL,
  subtype TEXT NOT NULL,
  from_version INTEGER,
  to_version INTEGER NOT NULL CHECK(to_version>0),
  snapshot_json TEXT NOT NULL CHECK(json_valid(snapshot_json) AND json_type(snapshot_json)='object'),
  change_reason TEXT NOT NULL,
  evidence_refs_json TEXT NOT NULL CHECK(json_valid(evidence_refs_json) AND json_type(evidence_refs_json)='array' AND json_array_length(evidence_refs_json)>0),
  actor_type TEXT NOT NULL CHECK(actor_type IN ('system','human')),
  principal_id TEXT NOT NULL,
  changed_at TEXT NOT NULL,
  FOREIGN KEY(company_id,memory_id) REFERENCES memories(company_id,memory_id),
  UNIQUE(memory_id,to_version),
  CHECK(
    (action='ADD' AND subtype='new' AND from_version IS NULL AND to_version=1) OR
    (action IN ('UPDATE','FLAG_DISPUTE','INVALIDATE') AND from_version IS NOT NULL AND from_version>0 AND to_version=from_version+1 AND (
      (action='UPDATE' AND subtype IN ('corroborate','refine','evolve','correct','status_change')) OR
      (action='FLAG_DISPUTE' AND subtype='conflict') OR
      (action='INVALIDATE' AND subtype='invalid')))
  )
) STRICT;

CREATE TABLE document_chunk_embeddings (
  embedding_id TEXT PRIMARY KEY,
  chunk_id TEXT NOT NULL REFERENCES document_chunks(chunk_id),
  embedding_model TEXT NOT NULL,
  embedding_dim INTEGER NOT NULL CHECK(embedding_dim>0),
  embedding_vector BLOB NOT NULL,
  input_hash TEXT NOT NULL CHECK(length(input_hash)=64 AND input_hash NOT GLOB '*[^a-f0-9]*'),
  created_at TEXT NOT NULL,
  UNIQUE(chunk_id,embedding_model),
  CHECK(length(embedding_vector)=4*embedding_dim)
) STRICT;

CREATE TABLE memory_embeddings (
  embedding_id TEXT PRIMARY KEY,
  memory_id TEXT NOT NULL REFERENCES memories(memory_id),
  embedding_model TEXT NOT NULL,
  embedding_dim INTEGER NOT NULL CHECK(embedding_dim>0),
  embedding_vector BLOB NOT NULL,
  input_hash TEXT NOT NULL CHECK(length(input_hash)=64 AND input_hash NOT GLOB '*[^a-f0-9]*'),
  created_at TEXT NOT NULL,
  UNIQUE(memory_id,embedding_model),
  CHECK(length(embedding_vector)=4*embedding_dim)
) STRICT;

CREATE VIRTUAL TABLE document_fts USING fts5(chunk_id UNINDEXED,section,content);
CREATE VIRTUAL TABLE memory_fts USING fts5(memory_id UNINDEXED,title,body);
CREATE INDEX idx_memories_company_category_topic ON memories(company_id,lifecycle_status,memory_category,topic_key);
CREATE INDEX idx_memories_active_risk ON memories(company_id,risk_status) WHERE lifecycle_status='active' AND memory_type='risk';
CREATE INDEX idx_memory_events_history ON memory_events(memory_id,changed_at DESC);
CREATE INDEX idx_documents_company_sha256 ON documents(company_id,file_sha256) WHERE file_sha256 IS NOT NULL;
