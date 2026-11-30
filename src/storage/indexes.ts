import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { z } from 'zod';
import * as c from '../domain/contracts.js';
import type { EmbeddingDescriptor, EmbeddingProvider } from '../providers/embedding.js';
import { decodeEmbedding, encodeEmbedding, indexInputHash, normalizeEmbedding } from './embeddings.js';
import { domainLexicon, lexicalDescriptor, memoryIndexText, normalizeIndexText, safeMatch, tokenize, topicLabels, type LexicalDescriptor } from './index-text.js';
import { canonical } from './source-files.js';

export type IndexScope = 'fts' | 'embeddings' | 'all';
export interface IndexedMemory { snapshot: c.HistoricalSnapshot }
export interface IndexedDocument {
  document_id: string;
  company_id: string;
  chunks: {
    chunk_id: string;
    chunk_index: number;
    content: string;
    chunk_hash: string;
    page_start: number | null;
    section: string | null;
  }[];
}
export interface MemoryEmbeddingBinding {
  company_id: string;
  memory_id: string;
  version: number;
  content_hash: string;
  input_hash: string;
  descriptor: EmbeddingDescriptor;
}
export interface IndexReport {
  checked: number;
  rebuilt: number;
  available: number;
  warnings: string[];
  error?: { code: 'MODEL_UNAVAILABLE' | 'INCONSISTENT_STORAGE' | 'INTERNAL_ERROR'; message: string };
}
interface Options {
  db: DatabaseSync;
  provider: EmbeddingProvider | undefined;
  readMemory: (company: string, id: string, version: number) => Promise<IndexedMemory>;
  readDocument: (company: string, id: string) => Promise<IndexedDocument>;
}

const memorySchema = z.object({ snapshot: c.historicalSnapshotSchema }).strict();
const documentSchema = z.object({
  document_id: c.idSchema, company_id: c.idSchema,
  chunks: z.array(z.object({ chunk_id: c.idSchema, chunk_index: z.number().int().nonnegative(), content: z.string().min(1), chunk_hash: c.hashSchema, page_start: z.number().int().positive().nullable(), section: z.string().nullable() }).strict()),
}).strict();
const memoryRecipe = 'memory-title-topic-body-v1';
const documentRecipe = 'document-chunk-plain-v1';

function report(checked = 0, available = 0, rebuilt = 0): IndexReport {
  return { checked, rebuilt, available, warnings: [] };
}
function unavailable(code: 'MODEL_UNAVAILABLE' | 'INCONSISTENT_STORAGE' | 'INTERNAL_ERROR', message: string): IndexReport {
  return { ...report(), warnings: [message], error: { code, message } };
}
function combine(...reports: IndexReport[]): IndexReport {
  const result = report();
  for (const item of reports) {
    result.checked += item.checked;
    result.rebuilt += item.rebuilt;
    result.available += item.available;
    result.warnings.push(...item.warnings);
    if (item.error && (!result.error || item.error.code === 'INCONSISTENT_STORAGE')) result.error = item.error;
  }
  return result;
}
function runtimeConfig(descriptor: EmbeddingDescriptor): string {
  return JSON.stringify({ runtime: descriptor.runtime, dimensions: descriptor.dimensions, document_recipe: descriptor.document_recipe, query_recipe: descriptor.query_recipe });
}
function lexicalVersion(descriptor: LexicalDescriptor): string {
  return JSON.stringify(descriptor);
}

// Digest binds exact float32 bytes to the persisted object/input/model identity.
function vectorDigest(row: { [key: string]: unknown }): string {
  const keys = ['company_id','memory_id','memory_version','content_hash','document_id','chunk_id','chunk_index','chunk_hash','input_hash','recipe_version','embedding_model','model_revision','runtime_config','embedding_dim'];
  const identity = keys.map(key => [key, row[key] ?? null]);
  return createHash('sha256').update('company-vector-integrity-v1\0').update(canonical(identity)).update(z.instanceof(Uint8Array).parse(row.embedding_vector)).digest('hex');
}
function checkedVector(row: { [key: string]: unknown }, dimensions: number): number[] {
  if (typeof row.vector_digest !== 'string' || row.vector_digest !== vectorDigest(row)) throw new Error('Vector integrity mismatch');
  return decodeEmbedding(z.instanceof(Uint8Array).parse(row.embedding_vector), dimensions);
}

/** Called within the caller's transaction; never signs database readback bytes. */
function insertCheckedVector(db: DatabaseSync, table: 'memory_embeddings' | 'document_chunk_embeddings', values: Record<string, SQLInputValue>): void {
  const expected: Record<string, SQLInputValue> = {...values, vector_digest: vectorDigest(values)};
  const columns = Object.keys(expected);
  db.prepare(`INSERT INTO ${table}(${columns.join(',')}) VALUES(${columns.map(()=>'?').join(',')})`).run(...Object.values(expected));
  const persisted = db.prepare(`SELECT * FROM ${table} WHERE embedding_id=?`).get(expected.embedding_id!);
  if (!persisted) throw new Error('Persisted vector missing');
  for (const [key,value] of Object.entries(expected)) {
    const actual = persisted[key];
    if (value instanceof Uint8Array ? !(actual instanceof Uint8Array) || !Buffer.from(value).equals(Buffer.from(actual)) : actual !== value) throw new Error('Persisted vector differs from trusted input');
  }
  checkedVector(persisted, z.number().int().positive().parse(expected.embedding_dim));
}

export class IndexManager {
  private readonly db: DatabaseSync;
  private readonly provider: EmbeddingProvider | undefined;
  private readonly readMemory: Options['readMemory'];
  private readonly readDocument: Options['readDocument'];

  constructor(options: Options) {
    this.db = options.db;
    this.provider = options.provider;
    this.readMemory = options.readMemory;
    this.readDocument = options.readDocument;
  }

  async syncMemory(company: string, id: string, version: number, scope: IndexScope): Promise<IndexReport> {
    const preflight = this.preflight(scope, 'memory');
    if (preflight) return preflight;
    try {
      if (scope === 'fts') return await this.syncMemoryFts(company, id, version);
      if (scope === 'embeddings') return await this.syncMemoryEmbedding(company, id, version);
      const fts = await this.syncMemoryFts(company, id, version);
      try { return combine(fts, await this.syncMemoryEmbedding(company, id, version)); }
      catch { return combine(fts, unavailableWithCheck('INCONSISTENT_STORAGE', `Memory ${id} embedding binding verification failed`)); }
    } catch {
      return unavailable('INCONSISTENT_STORAGE', `Memory ${id} authority or binding verification failed`);
    }
  }

  async syncDocument(company: string, id: string, scope: IndexScope): Promise<IndexReport> {
    const preflight = this.preflight(scope, 'document');
    if (preflight) return preflight;
    let value: IndexedDocument;
    try { value = await this.document(company, id); }
    catch { return unavailable('INCONSISTENT_STORAGE', `Document ${id} authority verification failed`); }
    const reports: IndexReport[] = [];
    for (const chunk of value.chunks) {
      if (scope !== 'embeddings') {
        try { reports.push(this.syncChunkFts(value, chunk)); }
        catch { reports.push(unavailableWithCheck('INCONSISTENT_STORAGE', `Chunk ${chunk.chunk_id} FTS binding verification failed`)); }
      }
      if (scope !== 'fts') {
        try { reports.push(await this.syncChunkEmbedding(value, chunk)); }
        catch { reports.push(unavailableWithCheck('INCONSISTENT_STORAGE', `Chunk ${chunk.chunk_id} embedding binding verification failed`)); }
      }
    }
    return combine(...reports);
  }

  async rebuild(company: string, scope: IndexScope): Promise<IndexReport> {
    const preflight = this.preflight(scope, 'both');
    if (preflight) return preflight;
    const result = report();
    result.warnings.push(...this.orphanWarnings(company, scope));
    for (const row of this.db.prepare('SELECT memory_id,version FROM memories WHERE company_id=? ORDER BY memory_id').all(company)) {
      const item = await this.syncMemory(company, z.string().parse(row.memory_id), z.number().int().positive().parse(row.version), scope);
      mergeInto(result, item);
    }
    for (const row of this.db.prepare('SELECT document_id FROM documents WHERE company_id=? ORDER BY document_id').all(company)) {
      const item = await this.syncDocument(company, z.string().parse(row.document_id), scope);
      mergeInto(result, item);
    }
    return result;
  }

  async readBoundEmbedding(binding: MemoryEmbeddingBinding): Promise<number[] | null> {
    // Safe current-only entry: the trusted reader verifies file/snapshot/SQL authority.
    const head = this.db.prepare('SELECT version FROM memories WHERE company_id=? AND memory_id=?').get(binding.company_id,binding.memory_id);
    if (!head || head.version !== binding.version) return null;
    const current = await this.memory(binding.company_id,binding.memory_id,binding.version);
    if (current.snapshot.content_hash !== binding.content_hash || indexInputHash(memoryIndexText(current.snapshot.metadata,current.snapshot.body),memoryRecipe) !== binding.input_hash) return null;
    const row = this.db.prepare(`SELECT * FROM memory_embeddings
      WHERE company_id=? AND memory_id=? AND memory_version=? AND content_hash=? AND input_hash=? AND recipe_version=?
        AND embedding_model=? AND model_revision=? AND runtime_config=? AND embedding_dim=?`).get(
      binding.company_id, binding.memory_id, binding.version, binding.content_hash, binding.input_hash, memoryRecipe,
      binding.descriptor.model, binding.descriptor.revision, runtimeConfig(binding.descriptor), binding.descriptor.dimensions,
    );
    if (!row) return null;
    try { return checkedVector(row, binding.descriptor.dimensions); }
    catch { return null; }
  }

  /** Internal adapter for future authorized Retrieval; current authority is always verified. */
  async readCurrentFts(company: string, id: string, version: number): Promise<{ title: string; body: string } | null> {
    const head = this.db.prepare('SELECT version FROM memories WHERE company_id=? AND memory_id=?').get(company,id);
    if (!head || head.version !== version) return null;
    const {snapshot} = await this.memory(company,id,version);
    if (this.preflight('fts','memory')) return null;
    const dictionary = this.dictionary(company);
    const rows=this.db.prepare('SELECT * FROM memory_fts WHERE company_id=? AND memory_id=?').all(company,id);
    const row=rows[0];
    if(rows.length!==1 || !row || row.memory_version!==version || row.content_hash!==snapshot.content_hash || row.input_hash!==indexInputHash(memoryIndexText(snapshot.metadata,snapshot.body),memoryRecipe) || row.recipe_version!==lexicalVersion(dictionary.descriptor)) return null;
    const title=tokenize(snapshot.metadata.title,dictionary.words).join(' '), body=tokenize(snapshot.body,dictionary.words).join(' ');
    if(row.title!==title || row.body!==body || row.topic_label!==tokenize(topicLabels[snapshot.metadata.topic_key as c.TopicKey],dictionary.words).join(' ')) return null;
    return {title,body};
  }

  /** Caller holds the SourceStorage authorization/recovery/serial gate throughout this read. */
  async rankCurrentFts(company: string, candidates: readonly c.HistoricalSnapshot[], query: string): Promise<{ matches: { memory_id: string; version: number; score: number }[]; missing: string[] }> {
    const missing: string[] = [];
    const rowids: number[] = [];
    const match = safeMatch(query,this.dictionary(company).words);
    if (this.preflight('fts','memory')) throw new Error('Shared FTS integrity check failed');
    for (const candidate of candidates) {
      const snapshot = c.historicalSnapshotSchema.parse(candidate);
      if (snapshot.metadata.company_id !== company) throw new Error('Candidate company mismatch');
      const head = this.db.prepare('SELECT version FROM memories WHERE company_id=? AND memory_id=?').get(company,snapshot.memory_id);
      if (!head || head.version !== snapshot.version) { missing.push(snapshot.memory_id); continue; }
      const current = await this.memory(company,snapshot.memory_id,snapshot.version);
      if (canonical(current.snapshot) !== canonical(snapshot)) throw new Error('Candidate differs from trusted current snapshot');
      if (!await this.readCurrentFts(company,snapshot.memory_id,snapshot.version)) { missing.push(snapshot.memory_id); continue; }
      const row = this.db.prepare('SELECT rowid FROM memory_fts WHERE company_id=? AND memory_id=?').get(company,snapshot.memory_id);
      rowids.push(z.number().int().parse(row?.rowid));
    }
    if (!match || rowids.length === 0) return { matches: [], missing };
    const rows = this.db.prepare(`SELECT memory_id,memory_version AS version,bm25(memory_fts) AS score FROM memory_fts
      WHERE company_id=? AND rowid IN (SELECT value FROM json_each(?)) AND memory_fts MATCH ?
      ORDER BY score ASC,memory_id COLLATE BINARY ASC,memory_version ASC`).all(company,JSON.stringify(rowids),match);
    return { matches: rows.map(row => ({ memory_id: z.string().parse(row.memory_id), version: z.number().int().positive().parse(row.version), score: z.number().finite().parse(row.score) })), missing };
  }

  /** Read-only document search. Every row is checked against verified source bytes and its index binding. */
  async rankDocumentFts(company: string, documentIds: readonly string[], query: string): Promise<{ matches: { document_id: string; chunk_id: string }[]; missing: string[] }> {
    if (this.preflight('fts', 'document')) throw new Error('Document FTS integrity check failed');
    const dictionary = this.dictionary(company);
    const recipe = lexicalVersion(dictionary.descriptor);
    const missing: string[] = [];
    const rowids: number[] = [];
    for (const documentId of documentIds) {
      const document = await this.document(company, documentId);
      for (const chunk of document.chunks) {
        const rows = this.db.prepare('SELECT rowid,* FROM document_fts WHERE company_id=? AND chunk_id=?').all(company, chunk.chunk_id);
        const text = normalizeIndexText(chunk.content);
        const row = rows[0];
        if (rows.length !== 1 || !row || row.document_id !== documentId || row.chunk_index !== chunk.chunk_index || row.chunk_hash !== chunk.chunk_hash || row.input_hash !== indexInputHash(text, documentRecipe) || row.recipe_version !== recipe || row.content !== tokenize(text, dictionary.words).join(' ') || (row.page_start ?? null) !== chunk.page_start || (row.section ?? null) !== chunk.section) {
          missing.push(chunk.chunk_id);
          continue;
        }
        rowids.push(z.number().int().parse(row.rowid));
      }
    }
    const match = safeMatch(query, dictionary.words);
    if (!match || rowids.length === 0) return { matches: [], missing };
    const rows = this.db.prepare(`SELECT document_id,chunk_id FROM document_fts
      WHERE company_id=? AND rowid IN (SELECT value FROM json_each(?)) AND document_fts MATCH ?
      ORDER BY bm25(document_fts) ASC,document_id COLLATE BINARY ASC,chunk_index ASC`).all(company, JSON.stringify(rowids), match);
    return { matches: rows.map(row => ({ document_id: c.idSchema.parse(row.document_id), chunk_id: c.idSchema.parse(row.chunk_id) })), missing };
  }

  /** Diagnostic only, after readBoundEmbedding returned null within the authorized caller gate. */
  explainUnavailableEmbedding(binding: MemoryEmbeddingBinding): 'missing' | 'binding_mismatch' | 'integrity_failure' {
    const row = this.db.prepare('SELECT * FROM memory_embeddings WHERE company_id=? AND memory_id=?').get(binding.company_id,binding.memory_id);
    if (!row) return 'missing';
    try { checkedVector(row,z.number().int().positive().parse(row.embedding_dim)); }
    catch { return 'integrity_failure'; }
    return 'binding_mismatch';
  }

  private preflight(scope: IndexScope, table: 'memory' | 'document' | 'both'): IndexReport | null {
    if (scope === 'embeddings') return null;
    const tables = table === 'both' ? ['memory_fts', 'document_fts'] : [table === 'memory' ? 'memory_fts' : 'document_fts'];
    try {
      for (const name of tables) this.db.prepare(`INSERT INTO ${name}(${name}) VALUES('integrity-check')`).run();
      return null;
    } catch {
      return unavailable('INCONSISTENT_STORAGE', 'Shared FTS integrity check failed; scoped repair withheld pending offline maintenance');
    }
  }

  private dictionary(company: string): { words: string[]; descriptor: LexicalDescriptor } {
    const row = z.object({ company_name: z.string().min(1), aliases_json: z.string() }).parse(this.db.prepare('SELECT company_name,aliases_json FROM companies WHERE company_id=?').get(company));
    const aliases = z.array(z.string().min(1)).parse(JSON.parse(row.aliases_json));
    const words = [row.company_name, ...aliases, ...domainLexicon, ...Object.values(topicLabels)];
    return { words, descriptor: lexicalDescriptor(words) };
  }

  /** Internal authorized caller only; historical snapshots use the same lexical policy without reading current indexes. */
  historicalLexicon(company: string): readonly string[] { return this.dictionary(company).words; }

  private async memory(company: string, id: string, version: number): Promise<IndexedMemory> {
    const value = memorySchema.parse(await this.readMemory(company, id, version));
    const snapshot = value.snapshot;
    if (snapshot.metadata.company_id !== company || snapshot.memory_id !== id || snapshot.version !== version) throw new Error('Memory reader identity mismatch');
    const row = this.db.prepare('SELECT company_id,version,content_hash FROM memories WHERE memory_id=?').get(id);
    if (!row || row.company_id !== company || row.version !== version || row.content_hash !== snapshot.content_hash) throw new Error('Memory is not the bound current projection');
    return value;
  }

  private async document(company: string, id: string): Promise<IndexedDocument> {
    const value = documentSchema.parse(await this.readDocument(company, id));
    if (value.company_id !== company || value.document_id !== id) throw new Error('Document reader identity mismatch');
    const owner = this.db.prepare('SELECT company_id FROM documents WHERE document_id=?').get(id);
    if (!owner || owner.company_id !== company) throw new Error('Document company mismatch');
    const rows = this.db.prepare('SELECT chunk_id,chunk_index,content,chunk_hash FROM document_chunks WHERE document_id=? ORDER BY chunk_index').all(id);
    if (canonical(rows) !== canonical(value.chunks.map(chunk => ({ chunk_id: chunk.chunk_id, chunk_index: chunk.chunk_index, content: chunk.content, chunk_hash: chunk.chunk_hash })))) throw new Error('Document chunks differ from verified SQL projection');
    return value;
  }

  private async syncMemoryFts(company: string, id: string, version: number): Promise<IndexReport> {
    const value = await this.memory(company, id, version);
    const snapshot = value.snapshot;
    const text = memoryIndexText(snapshot.metadata, snapshot.body);
    const inputHash = indexInputHash(text, memoryRecipe);
    const dictionary = this.dictionary(company);
    const recipe = lexicalVersion(dictionary.descriptor);
    const words = dictionary.words;
    const expected = {
      title: tokenize(snapshot.metadata.title, words).join(' '),
      topic: tokenize(topicLabels[snapshot.metadata.topic_key as c.TopicKey], words).join(' '),
      body: tokenize(snapshot.body, words).join(' '),
    };
    const rows = this.db.prepare('SELECT rowid,* FROM memory_fts WHERE company_id=? AND memory_id=?').all(company, id);
    const ready = rows.length === 1 && rows[0]!.memory_version === version && rows[0]!.content_hash === snapshot.content_hash && rows[0]!.input_hash === inputHash && rows[0]!.recipe_version === recipe && rows[0]!.title === expected.title && rows[0]!.topic_label === expected.topic && rows[0]!.body === expected.body;
    if (ready) return report(1, 1, 0);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const current = this.db.prepare('SELECT company_id,version,content_hash FROM memories WHERE memory_id=?').get(id);
      if (!current || current.company_id !== company || current.version !== version || current.content_hash !== snapshot.content_hash) throw new Error('Memory changed before FTS commit');
      this.db.prepare('DELETE FROM memory_fts WHERE company_id=? AND memory_id=?').run(company, id);
      this.db.prepare(`INSERT INTO memory_fts(company_id,memory_id,memory_version,content_hash,input_hash,recipe_version,title,topic_label,body)
        VALUES(?,?,?,?,?,?,?,?,?)`).run(company, id, version, snapshot.content_hash, inputHash, recipe, expected.title, expected.topic, expected.body);
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
    return report(1, 1, 1);
  }

  private syncChunkFts(value: IndexedDocument, chunk: IndexedDocument['chunks'][number]): IndexReport {
    const text = normalizeIndexText(chunk.content);
    const inputHash = indexInputHash(text, documentRecipe);
    const dictionary = this.dictionary(value.company_id);
    const recipe = lexicalVersion(dictionary.descriptor);
    const tokenized = tokenize(text, dictionary.words).join(' ');
    const rows = this.db.prepare('SELECT rowid,* FROM document_fts WHERE company_id=? AND chunk_id=?').all(value.company_id, chunk.chunk_id);
    const ready = rows.length === 1 && rows[0]!.document_id === value.document_id && rows[0]!.chunk_index === chunk.chunk_index && rows[0]!.chunk_hash === chunk.chunk_hash && rows[0]!.input_hash === inputHash && rows[0]!.recipe_version === recipe && rows[0]!.content === tokenized && (rows[0]!.page_start ?? null) === chunk.page_start && (rows[0]!.section ?? null) === chunk.section;
    if (ready) return report(1, 1, 0);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const current = this.db.prepare('SELECT d.company_id,c.chunk_index,c.chunk_hash FROM document_chunks c JOIN documents d ON d.document_id=c.document_id WHERE c.chunk_id=?').get(chunk.chunk_id);
      if (!current || current.company_id !== value.company_id || current.chunk_index !== chunk.chunk_index || current.chunk_hash !== chunk.chunk_hash) throw new Error('Chunk changed before FTS commit');
      this.db.prepare('DELETE FROM document_fts WHERE company_id=? AND chunk_id=?').run(value.company_id, chunk.chunk_id);
      this.db.prepare(`INSERT INTO document_fts(company_id,document_id,chunk_id,chunk_index,chunk_hash,input_hash,recipe_version,page_start,section,content)
        VALUES(?,?,?,?,?,?,?,?,?,?)`).run(value.company_id, value.document_id, chunk.chunk_id, chunk.chunk_index, chunk.chunk_hash, inputHash, recipe, chunk.page_start, chunk.section, tokenized);
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
    return report(1, 1, 1);
  }

  private async syncMemoryEmbedding(company: string, id: string, version: number): Promise<IndexReport> {
    const value = await this.memory(company, id, version);
    const snapshot = value.snapshot;
    const text = memoryIndexText(snapshot.metadata, snapshot.body);
    const inputHash = indexInputHash(text, memoryRecipe);
    const binding = { company_id: company, memory_id: id, version, content_hash: snapshot.content_hash, input_hash: inputHash };
    if (this.provider) {
      const ready = await this.readBoundEmbedding({ ...binding, descriptor: this.provider.descriptor });
      if (ready) return report(1, 1, 0);
    } else return unavailableWithCheck('MODEL_UNAVAILABLE', `Memory ${id} embedding unavailable: model not configured`);
    const reusable = this.reusableMemoryVector(company, id, inputHash, this.provider.descriptor);
    let vector = reusable;
    if (!vector) {
      let embedded: readonly number[][];
      try { embedded = await this.provider.embed([text]); }
      catch { return unavailableWithCheck('MODEL_UNAVAILABLE', `Memory ${id} embedding provider unavailable`); }
      if (embedded.length !== 1 || !embedded[0]) throw new Error('Embedding response count mismatch');
      vector = normalizeEmbedding(embedded[0], this.provider.descriptor.dimensions);
    }
    const bytes = encodeEmbedding(vector);
    const after = await this.memory(company, id, version);
    if (canonical(after) !== canonical(value)) throw new Error('Memory changed while embedding');
    this.assertNoCrossCompanyVector('memory', id, company);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const current = this.db.prepare('SELECT company_id,version,content_hash FROM memories WHERE memory_id=?').get(id);
      if (!current || current.company_id !== company || current.version !== version || current.content_hash !== snapshot.content_hash) throw new Error('Memory changed before vector commit');
      this.db.prepare('DELETE FROM memory_embeddings WHERE memory_id=?').run(id);
      insertCheckedVector(this.db,'memory_embeddings', {
        embedding_id:`emb_${randomUUID().replaceAll('-', '')}`,memory_id:id,embedding_model:this.provider.descriptor.model,
        embedding_dim:this.provider.descriptor.dimensions,embedding_vector:bytes,input_hash:inputHash,created_at:new Date().toISOString(),
        company_id:company,memory_version:version,content_hash:snapshot.content_hash,recipe_version:memoryRecipe,
        model_revision:this.provider.descriptor.revision,runtime_config:runtimeConfig(this.provider.descriptor),
      });
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
    checkedVector(this.db.prepare('SELECT * FROM memory_embeddings WHERE memory_id=? AND company_id=? AND memory_version=?').get(id,company,version)!,this.provider.descriptor.dimensions);
    return report(1, 1, 1);
  }

  private async syncChunkEmbedding(value: IndexedDocument, chunk: IndexedDocument['chunks'][number]): Promise<IndexReport> {
    if (!this.provider) return unavailableWithCheck('MODEL_UNAVAILABLE', `Chunk ${chunk.chunk_id} embedding unavailable: model not configured`);
    const text = normalizeIndexText(chunk.content);
    const inputHash = indexInputHash(text, documentRecipe);
    const exact = this.db.prepare(`SELECT * FROM document_chunk_embeddings WHERE company_id=? AND chunk_id=? AND document_id=? AND chunk_index=? AND chunk_hash=? AND input_hash=? AND recipe_version=? AND embedding_model=? AND model_revision=? AND runtime_config=? AND embedding_dim=?`).get(
      value.company_id, chunk.chunk_id, value.document_id, chunk.chunk_index, chunk.chunk_hash, inputHash, documentRecipe, this.provider.descriptor.model, this.provider.descriptor.revision, runtimeConfig(this.provider.descriptor), this.provider.descriptor.dimensions,
    );
    if (exact) {
      try { checkedVector(exact, this.provider.descriptor.dimensions); return report(1, 1, 0); } catch { /* regenerate below */ }
    }
    let vector: number[] | null = null;
    const reusable = this.db.prepare(`SELECT * FROM document_chunk_embeddings WHERE company_id=? AND chunk_id=? AND input_hash=? AND recipe_version=? AND embedding_model=? AND model_revision=? AND runtime_config=? AND embedding_dim=?`).get(
      value.company_id, chunk.chunk_id, inputHash, documentRecipe, this.provider.descriptor.model, this.provider.descriptor.revision, runtimeConfig(this.provider.descriptor), this.provider.descriptor.dimensions,
    );
    if (reusable) {
      try { vector = checkedVector(reusable, this.provider.descriptor.dimensions); } catch { /* regenerate below */ }
    }
    if (!vector) {
      let embedded: readonly number[][];
      try { embedded = await this.provider.embed([text]); }
      catch { return unavailableWithCheck('MODEL_UNAVAILABLE', `Chunk ${chunk.chunk_id} embedding provider unavailable`); }
      if (embedded.length !== 1 || !embedded[0]) throw new Error('Embedding response count mismatch');
      vector = normalizeEmbedding(embedded[0], this.provider.descriptor.dimensions);
    }
    const bytes = encodeEmbedding(vector);
    const after = await this.document(value.company_id, value.document_id);
    if (canonical(after) !== canonical(value)) throw new Error('Document changed while embedding');
    this.assertNoCrossCompanyVector('chunk', chunk.chunk_id, value.company_id);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const current = this.db.prepare('SELECT d.company_id,c.chunk_index,c.chunk_hash FROM document_chunks c JOIN documents d ON d.document_id=c.document_id WHERE c.chunk_id=?').get(chunk.chunk_id);
      if (!current || current.company_id !== value.company_id || current.chunk_index !== chunk.chunk_index || current.chunk_hash !== chunk.chunk_hash) throw new Error('Chunk changed before vector commit');
      this.db.prepare('DELETE FROM document_chunk_embeddings WHERE chunk_id=?').run(chunk.chunk_id);
      insertCheckedVector(this.db,'document_chunk_embeddings', {
        embedding_id:`emb_${randomUUID().replaceAll('-', '')}`,chunk_id:chunk.chunk_id,embedding_model:this.provider.descriptor.model,
        embedding_dim:this.provider.descriptor.dimensions,embedding_vector:bytes,input_hash:inputHash,created_at:new Date().toISOString(),
        company_id:value.company_id,document_id:value.document_id,chunk_index:chunk.chunk_index,chunk_hash:chunk.chunk_hash,
        recipe_version:documentRecipe,model_revision:this.provider.descriptor.revision,runtime_config:runtimeConfig(this.provider.descriptor),
      });
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
    return report(1, 1, 1);
  }

  private reusableMemoryVector(company: string, id: string, inputHash: string, descriptor: EmbeddingDescriptor): number[] | null {
    const row = this.db.prepare(`SELECT * FROM memory_embeddings WHERE company_id=? AND memory_id=? AND input_hash=? AND recipe_version=? AND embedding_model=? AND model_revision=? AND runtime_config=? AND embedding_dim=?`).get(
      company, id, inputHash, memoryRecipe, descriptor.model, descriptor.revision, runtimeConfig(descriptor), descriptor.dimensions,
    );
    if (!row) return null;
    try { return checkedVector(row, descriptor.dimensions); } catch { return null; }
  }

  private assertNoCrossCompanyVector(kind: 'memory' | 'chunk', id: string, company: string): void {
    const table = kind === 'memory' ? 'memory_embeddings' : 'document_chunk_embeddings';
    const column = kind === 'memory' ? 'memory_id' : 'chunk_id';
    if (this.db.prepare(`SELECT 1 AS found FROM ${table} WHERE ${column}=? AND company_id IS NOT NULL AND company_id<>? LIMIT 1`).get(id, company)) throw new Error('Cross-company vector binding');
  }

  private orphanWarnings(company: string, scope: IndexScope): string[] {
    const warnings: string[] = [];
    if (scope !== 'embeddings') {
      const memories = this.db.prepare(`SELECT f.memory_id FROM memory_fts f WHERE f.company_id=? AND NOT EXISTS(SELECT 1 FROM memories m WHERE m.company_id=f.company_id AND m.memory_id=f.memory_id)`).all(company);
      const chunks = this.db.prepare(`SELECT f.chunk_id FROM document_fts f WHERE f.company_id=? AND NOT EXISTS(SELECT 1 FROM document_chunks c JOIN documents d ON d.document_id=c.document_id WHERE d.company_id=f.company_id AND c.chunk_id=f.chunk_id)`).all(company);
      for (const row of memories) warnings.push(`orphan Memory FTS row excluded: ${String(row.memory_id)}`);
      for (const row of chunks) warnings.push(`orphan Chunk FTS row excluded: ${String(row.chunk_id)}`);
    }
    if (scope !== 'fts') {
      const memories = this.db.prepare(`SELECT e.memory_id FROM memory_embeddings e WHERE e.company_id=? AND NOT EXISTS(SELECT 1 FROM memories m WHERE m.company_id=e.company_id AND m.memory_id=e.memory_id)`).all(company);
      const chunks = this.db.prepare(`SELECT e.chunk_id FROM document_chunk_embeddings e WHERE e.company_id=? AND NOT EXISTS(SELECT 1 FROM document_chunks c JOIN documents d ON d.document_id=c.document_id WHERE d.company_id=e.company_id AND c.chunk_id=e.chunk_id)`).all(company);
      for (const row of memories) warnings.push(`orphan Memory embedding row excluded: ${String(row.memory_id)}`);
      for (const row of chunks) warnings.push(`orphan Chunk embedding row excluded: ${String(row.chunk_id)}`);
    }
    return warnings;
  }
}

function unavailableWithCheck(code: 'MODEL_UNAVAILABLE' | 'INCONSISTENT_STORAGE' | 'INTERNAL_ERROR', message: string): IndexReport {
  return { ...report(1, 0, 0), warnings: [message], error: { code, message } };
}
function mergeInto(target: IndexReport, item: IndexReport): void {
  target.checked += item.checked;
  target.rebuilt += item.rebuilt;
  target.available += item.available;
  target.warnings.push(...item.warnings);
  if (item.error && (!target.error || item.error.code === 'INCONSISTENT_STORAGE')) target.error = item.error;
}
