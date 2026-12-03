import { hybridRecall, recallConfigSchema, recallResultSchema, type RecallConfig, type RecallResult } from '../retrieval/hybrid.js';
import {historicalRecall,historicalRecallResultSchema,type HistoricalRecallResult} from '../retrieval/history.js';
import { selectionInputSchema, selectionResultSchema, type SelectionInput, type SelectionResult } from '../retrieval/metadata-sql.js';
import { selectRetrievalMetadata } from './retrieval-reader.js';
import { randomUUID } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { parseDocument, stringify } from 'yaml';
import { z } from 'zod';
import * as c from '../domain/contracts.js';
import type { MemoryStorage } from '../domain/ports.js';
import { canonical, materializeFile, readVerified, sha256, sourceFile, sourceFileSchema, type SourceFile } from './source-files.js';
import { MemoryPersistence, MemoryError, type StateApprover } from './memory-store.js';
import { IndexManager } from './indexes.js';
import type { EmbeddingProvider } from '../providers/embedding.js';
import { resolveDataPath } from './paths.js';
import { normalizeIndexText } from './index-text.js';
import { parseRetrievalQueryText } from '../retrieval/filter-builder.js';

const roots = new Set<string>();
const requestHeader = z.object({ request_id: c.idSchema, subject: c.subjectSchema }).passthrough();
const storedMessage = c.appendContextInputSchema.shape.messages.element.extend({ available_at: c.utcSchema });
const contextFile = z.object({ context_id: c.idSchema, company_id: c.idSchema, session_id: c.idSchema, source_type: c.appendContextInputSchema.shape.source_type, messages: z.array(storedMessage) }).strict();
type ContextFile = z.infer<typeof contextFile>;
const contextTrustInput = c.resolveSourcesInputSchema;
export const contextTrustResultSchema = c.resultSchema(z.object({ records: z.array(z.object({
  ref: c.sourceRefSchema,
  evidence: c.sourceEvidenceSchema,
  role: storedMessage.shape.role,
  source_type: contextFile.shape.source_type,
  independent_refs: z.array(c.sourceRefSchema),
}).strict()) }).strict());
export type ContextTrustResult = z.infer<typeof contextTrustResultSchema>;
const workbenchListInputSchema = z.object({ request_id: c.idSchema, subject: c.subjectSchema, auth: c.authContextSchema, as_of: c.utcSchema.nullable() }).strict();
const workbenchEventListResultSchema = c.resultSchema(z.object({ events: z.array(c.memoryEventSchema) }).strict());
const sourceCatalogSegmentSchema = z.object({
  source_ref: c.sourceRefSchema, available_at: c.utcSchema, text: z.string(), page: z.number().nullable(), section: z.string().nullable(),
  role: z.enum(['user','assistant','system','tool']).optional(), occurred_at: c.utcSchema.nullable().optional(),
}).strict();
const sourceCatalogEntrySchema = z.discriminatedUnion('source_kind', [
  z.object({
    source_kind: z.literal('document'), company_id: c.idSchema, document_id: c.idSchema, title: z.string().min(1),
    document_type: c.ingestDocumentInputSchema.shape.metadata.shape.document_type, published_at: c.utcSchema.nullable(),
    report_period: c.reportPeriodSchema.nullable(), available_at: c.utcSchema, segments: z.array(sourceCatalogSegmentSchema),
  }).strict(),
  z.object({
    source_kind: z.literal('context'), company_id: c.idSchema, context_id: c.idSchema, title: z.string().min(1),
    source_type: c.appendContextInputSchema.shape.source_type, created_at: c.utcSchema, segments: z.array(sourceCatalogSegmentSchema),
  }).strict(),
]);
const workbenchSourceListResultSchema = c.resultSchema(z.object({ sources: z.array(sourceCatalogEntrySchema) }).strict());
const sourceCatalogDocumentRowSchema = z.object({
  document_id: c.idSchema, company_id: c.idSchema, filename: z.string().min(1),
  document_type: c.ingestDocumentInputSchema.shape.metadata.shape.document_type, published_at: c.utcSchema.nullable(),
  report_period: c.reportPeriodSchema.nullable(), uploaded_at: c.utcSchema, parsed_at: c.utcSchema.nullable(),
  parse_status: z.enum(['completed','pending','failed']),
}).strict();
const sourceCatalogContextRowSchema = z.object({ context_id: c.idSchema, file_path: z.string(), content_hash: c.hashSchema, created_at: c.utcSchema }).strict();
type FailureStatus = 'ERROR' | 'INVALID_INPUT' | 'FORBIDDEN' | 'UNSUPPORTED_SUBJECT' | 'NO_MATCH';
class SourceError extends Error {
  constructor(readonly status: FailureStatus, readonly code: z.infer<typeof c.errorCodeSchema>, message: string) { super(message); }
}
const failure = (status: FailureStatus, code: z.infer<typeof c.errorCodeSchema>, message: string) => new SourceError(status, code, message);
const id = (prefix: string) => `${prefix}_${randomUUID().replaceAll('-', '')}`;

/** Trusted runtime adapter, one service per root. DB ownership transfers to this service. */
export class SourceStorage implements MemoryStorage {
  private tail: Promise<unknown> = Promise.resolve();
  private closed = false;
  private readonly memories: MemoryPersistence;
  private readonly indexes: IndexManager;
  private constructor(readonly root: string, readonly db: DatabaseSync, approver: StateApprover | undefined, private readonly provider: EmbeddingProvider | undefined, private readonly retrieval:RecallConfig) {
    this.memories=new MemoryPersistence(root,db,(company,ref,asOf)=>this.source(company,ref,asOf),approver);
    this.indexes=new IndexManager({
      db,provider,
      readMemory:async(company,id,version)=>({snapshot:await this.memories.readCurrentSnapshot(company,id,version)}),
      readDocument:async(company,id)=>{
        const checked=await this.verifyDocument(company,id);
        return {document_id:id,company_id:company,chunks:checked.chunks.map(chunk=>({...chunk,chunk_hash:chunk.chunk_hash??sha256(chunk.content)}))};
      },
    });
  }

  static async open(root: string, db: DatabaseSync, options: { approveStates?: StateApprover; embeddingProvider?: EmbeddingProvider; retrieval?:RecallConfig } = {}): Promise<SourceStorage> {
    const key = process.platform === 'win32' ? resolve(root).toLowerCase() : resolve(root);
    const databasePath = z.string().parse(db.prepare('PRAGMA database_list').all().find(row => row.name === 'main')?.file);
    const expectedPath = join(key, 'memory.db');
    if ((process.platform === 'win32' ? databasePath.toLowerCase() : databasePath) !== expectedPath) throw new Error('Source database must be root/memory.db');
    if (roots.has(key)) throw new Error('Source root already open in this process');
    const retrieval=recallConfigSchema.parse(options.retrieval??{});
    roots.add(key);
    const store = new SourceStorage(key, db, options.approveStates, options.embeddingProvider, retrieval);
    try { await resolveDataPath(key, 'companies'); await store.recover(); return store; }
    catch (error) { store.close(); throw error; }
  }

  close(): void {
    if (!this.closed) { this.db.close(); roots.delete(this.root); this.closed = true; }
  }

  /** Internal Agent read gate: recover before the host samples an Update cutoff. */
  prepareCurrentDecision(input: { request_id: string; subject: { type: 'company'; id: string }; auth: c.AuthContext }) {
    const schema = z.object({ request_id: c.idSchema, subject: c.subjectSchema, auth: c.authContextSchema }).strict();
    const result = c.resultSchema(z.object({ latest_changed_at: c.utcSchema.nullable() }).strict());
    return this.invoke(input, schema, result, 'read', async value => {
      const row = this.db.prepare('SELECT MAX(changed_at) AS latest_changed_at FROM memory_events WHERE company_id=?').get(value.subject.id);
      return { request_id: value.request_id, status: 'OK', data: { latest_changed_at: row?.latest_changed_at === null ? null : c.utcSchema.parse(row?.latest_changed_at) } };
    });
  }

  /** Internal Agent receipt lookup; the frozen MemoryStorage ports are unchanged. */
  getPublishedEvent(input: { request_id: string; subject: { type: 'company'; id: string }; auth: c.AuthContext; operation_id: string }) {
    const schema = z.object({ request_id: c.idSchema, subject: c.subjectSchema, auth: c.authContextSchema, operation_id: c.idSchema }).strict();
    const result = c.resultSchema(z.object({ event_id: c.idSchema }).strict());
    return this.invoke(input, schema, result, 'read', async value => {
      const row = this.db.prepare('SELECT e.event_id FROM memory_events e WHERE e.operation_id=? AND e.company_id=?').get(value.operation_id, value.subject.id);
      if (!row) throw failure('NO_MATCH', 'NO_MATCH', 'No published event for operation');
      return { request_id: value.request_id, status: 'OK', data: { event_id: c.idSchema.parse(row.event_id) } };
    });
  }

  /** Internal replay gate: a retry cannot create a previously unrecorded Memory operation. */
  hasRecordedMemoryOperation(input: { request_id: string; subject: { type: 'company'; id: string }; auth: c.AuthContext; operation_id: string }) {
    const schema = z.object({ request_id: c.idSchema, subject: c.subjectSchema, auth: c.authContextSchema, operation_id: c.idSchema }).strict();
    const result = c.resultSchema(z.object({ recorded: z.literal(true) }).strict());
    return this.invoke(input, schema, result, 'read', async value => {
      const row = this.db.prepare('SELECT company_id,principal_id FROM memory_operations WHERE operation_id=?').get(value.operation_id);
      if (!row) throw failure('NO_MATCH', 'NO_MATCH', 'Memory operation was never recorded');
      if (row.company_id !== value.subject.id || row.principal_id !== value.auth.principal_id)
        throw failure('ERROR', 'IDEMPOTENCY_CONFLICT', 'Memory operation belongs to a different actor or company');
      return { request_id: value.request_id, status: 'OK', data: { recorded: true } };
    });
  }

  private async recover(): Promise<void> {
    for (const row of this.db.prepare('SELECT rowid,company_id,files_json FROM source_operations WHERE files_json IS NOT NULL ORDER BY rowid').all()) {
      const company = c.idSchema.parse(row.company_id);
      const files = z.array(sourceFileSchema).parse(JSON.parse(z.string().parse(row.files_json)));
      await this.verifyFileOwnership(company, files);
      for (const file of files) await materializeFile(this.root, company, file);
      this.db.prepare('UPDATE source_operations SET files_json=NULL WHERE rowid=?').run(row.rowid!);
    }
    await this.memories.recover();
  }

  private invoke<T extends z.ZodType, R extends z.ZodType>(raw: unknown, schema: T, result: R, capability: 'read' | 'write' | 'rebuild_indexes', fn: (input: z.infer<T>) => Promise<unknown>): Promise<z.infer<R>> {
    const execute = async () => {
      let requestId = 'invalid_request';
      try {
        if (this.closed) throw failure('ERROR', 'INTERNAL_ERROR', 'Source service closed');
        const checkedHeader = requestHeader.safeParse(raw);
        if (!checkedHeader.success) throw failure('INVALID_INPUT', 'INVALID_INPUT', 'Invalid request header');
        const header = checkedHeader.data; requestId = header.request_id;
        if (header.subject.type === 'user') throw failure('UNSUPPORTED_SUBJECT', 'UNSUPPORTED_SUBJECT', 'User memory unsupported');
        const auth = c.authContextSchema.safeParse(header.auth);
        if (!auth.success || !auth.data.authorized_company_ids.includes(header.subject.id) || !auth.data.capabilities.includes(capability)) throw failure('FORBIDDEN', 'FORBIDDEN', 'Company or capability not authorized');
        const checkedInput = schema.safeParse(raw);
        if (!checkedInput.success) throw failure('INVALID_INPUT', 'INVALID_INPUT', 'Input does not match the contract');
        const input = checkedInput.data;
        if (!this.db.prepare('SELECT company_id FROM companies WHERE company_id=?').get(header.subject.id)) throw failure('INVALID_INPUT', 'INVALID_INPUT', 'Company must be registered by trusted management');
        await resolveDataPath(this.root, `companies/${header.subject.id}/source-identity-check`);
        try { await this.recover(); } catch { throw failure('ERROR', 'INCONSISTENT_STORAGE', 'Source recovery required'); }
        return result.parse(await fn(input));
      } catch (error) {
        const known = error instanceof SourceError || error instanceof MemoryError ? error : failure('ERROR', 'INCONSISTENT_STORAGE', 'Source persistence or integrity check failed');
        return result.parse({ request_id: requestId, status: known.status, error: { code: known.code, message: known.message, retryable: false } });
      }
    };
    const next = this.tail.then(execute, execute);
    this.tail = next.catch(() => undefined);
    return next;
  }

  /** Internal R1 candidate selection; not a complete Retrieval result. */
  selectRetrievalCandidates(input:SelectionInput):Promise<SelectionResult> {
    return this.invoke(input,selectionInputSchema,selectionResultSchema,'read',value=>selectRetrievalMetadata(this.db,this.memories,value));
  }

  /** Internal read-only event history for the local workbench; public MemoryStorage ports stay frozen. */
  listCompanyEvents(input: unknown) {
    return this.invoke(input,workbenchListInputSchema,workbenchEventListResultSchema,'read',async value=>({
      request_id:value.request_id,status:'OK',data:{events:await this.memories.listCompanyEvents(value.subject.id,value.as_of)},
    }));
  }

  /** Verified company evidence catalog for the local workbench; only parsed document chunks and stored context messages are exposed. */
  listCompanySources(input: unknown) {
    return this.invoke(input,workbenchListInputSchema,workbenchSourceListResultSchema,'read',async value=>{
      const company=value.subject.id;
      const sources=[];
      let unavailableDocuments=0;
      let pendingDocuments=0;
      const documentRows=this.db.prepare('SELECT document_id,company_id,filename,document_type,published_at,report_period,uploaded_at,parsed_at,parse_status FROM documents WHERE company_id=? ORDER BY document_id').all(company);
      for(const raw of documentRows){
        const row=sourceCatalogDocumentRowSchema.parse(raw);
        if(value.as_of!==null&&row.uploaded_at>value.as_of)continue;
        if(row.parse_status!=='completed'||row.parsed_at===null){unavailableDocuments++;if(row.parse_status==='pending')pendingDocuments++;continue;}
        if(value.as_of!==null&&(row.uploaded_at>value.as_of||row.parsed_at>value.as_of))continue;
        const {doc,chunks}=await this.verifyDocument(company,row.document_id);
        const segments=chunks.map(chunk=>({
          source_ref:{type:'document_chunk' as const,document_id:row.document_id,chunk_id:chunk.chunk_id},
          available_at:doc.parsed_at!,text:chunk.content,page:chunk.page_start??null,section:chunk.section??null,
        }));
        sources.push({source_kind:'document' as const,company_id:company,document_id:row.document_id,title:row.filename,document_type:doc.document_type,
          published_at:doc.published_at,report_period:doc.report_period,available_at:doc.parsed_at!,segments});
      }
      const contextRows=this.db.prepare('SELECT context_id,file_path,content_hash,created_at FROM contexts WHERE company_id=? ORDER BY context_id').all(company);
      for(const raw of contextRows){
        const row=sourceCatalogContextRowSchema.parse(raw);
        if(value.as_of!==null&&row.created_at>value.as_of)continue;
        const context=await this.checkedContext(row,company,row.context_id);
        const segments=context.messages.filter(message=>value.as_of===null||message.available_at<=value.as_of).map(message=>({
          source_ref:{type:'context_message' as const,context_id:context.context_id,message_id:message.message_id},
          available_at:message.available_at,text:message.body,page:null,section:`message:${message.message_id}`,
          role:message.role,occurred_at:message.occurred_at,
        }));
        if(segments.length) sources.push({source_kind:'context' as const,company_id:company,context_id:context.context_id,title:context.context_id,
          source_type:context.source_type,created_at:row.created_at,segments});
      }
      if(unavailableDocuments>0)return {request_id:value.request_id,status:'PARTIAL',data:{sources},error:{code:'SOURCE_UNAVAILABLE',message:`${unavailableDocuments} 份已登记资料尚未解析或解析失败，来源目录不完整。`,retryable:pendingDocuments>0}};
      return {request_id:value.request_id,status:'OK',data:{sources}};
    });
  }

  /** Internal R2 recall: selection and all index IO stay inside the same gate. */
  recallCurrentCandidates(input:SelectionInput):Promise<RecallResult> {
    return this.invoke(input,selectionInputSchema,recallResultSchema,'read',async value=>{
      try {
      const selection=await selectRetrievalMetadata(this.db,this.memories,value);
      if(selection.status!=='OK')throw new MemoryError('ERROR','INCONSISTENT_STORAGE','Candidate selection incomplete');
      const result=await hybridRecall(value,selection.data.snapshots,this.indexes,this.provider,this.retrieval);
      if(value.filter.as_of!==null||value.filter.read_scope==='history')return result;
      // A channel failure must not mask authority changed externally during network IO.
      for(const snapshot of selection.data.snapshots){
        const current=await this.memories.readCurrentSnapshot(value.subject.id,snapshot.memory_id,snapshot.version);
        if(canonical(current)!==canonical(snapshot))throw new MemoryError('ERROR','INCONSISTENT_STORAGE','Authority changed during recall');
      }
      return result;
      }catch(error){
        if(error instanceof MemoryError&&error.status==='NO_MATCH')throw new MemoryError('ERROR','INCONSISTENT_STORAGE','Previously selected authority is no longer available');
        throw error;
      }
    });
  }

  /** Internal R3 path; snapshot selection, lexical scan and evidence stay in one read gate. */
  recallHistoricalCandidates(input:SelectionInput):Promise<HistoricalRecallResult> {
    return this.invoke(input,selectionInputSchema,historicalRecallResultSchema,'read',async value=>{
      if(value.filter.as_of===null)return {request_id:value.request_id,status:'INVALID_INPUT',error:{code:'INVALID_INPUT',message:'Historical recall requires as_of',retryable:false}};
      const selection=await selectRetrievalMetadata(this.db,this.memories,value);
      if(selection.status!=='OK')throw new MemoryError('ERROR','INCONSISTENT_STORAGE','Historical candidate selection incomplete');
      const result=await historicalRecall(value,selection.data.snapshots,this.indexes.historicalLexicon(value.subject.id),this.retrieval,(ref,asOf)=>this.source(value.subject.id,ref,asOf));
      for(const snapshot of selection.data.snapshots){
        let checked:c.GetMemoryResult;
        try{checked=await this.memories.get({request_id:value.request_id,subject:value.subject,auth:value.auth,memory_id:snapshot.memory_id,as_of:value.filter.as_of});}
        catch(error){if(error instanceof MemoryError&&error.status==='NO_MATCH')throw new MemoryError('ERROR','INCONSISTENT_STORAGE','Historical authority disappeared during evidence lookup');throw error;}
        if(checked.status!=='OK'||canonical(checked.data.snapshot)!==canonical(snapshot))throw new MemoryError('ERROR','INCONSISTENT_STORAGE','Historical authority changed during evidence lookup');
      }
      return result;
    });
  }

  private async replay(company: string, principal: string, operation: string, kind: string, payload: unknown): Promise<unknown | undefined> {
    if(this.db.prepare('SELECT operation_id FROM memory_operations WHERE company_id=? AND principal_id=? AND operation_id=?').get(company,principal,operation))throw failure('ERROR','IDEMPOTENCY_CONFLICT','Operation already used for Memory');
    const row = this.db.prepare('SELECT kind,payload_hash,result_json FROM source_operations WHERE company_id=? AND principal_id=? AND operation_id=?').get(company, principal, operation);
    if (!row) return undefined;
    if (row.kind !== kind || row.payload_hash !== sha256(canonical(payload))) throw failure('ERROR', 'IDEMPOTENCY_CONFLICT', 'Operation ID already used with different content');
    const receipt = z.object({ request_id: c.idSchema, status: z.enum(['OK', 'PARTIAL']), data: z.object({ reused: z.boolean() }).passthrough(), error: c.errorSchema.optional() }).parse(JSON.parse(z.string().parse(row.result_json)));
    if (kind === 'document') {
      const data = c.ingestDocumentResultSchema.parse(receipt);
      if (data.status !== 'OK' && data.status !== 'PARTIAL') throw new Error('Invalid receipt');
      const checked = await this.verifyDocument(company, data.data.document_id);
      const requested = z.object({ file: z.object({ sha256: c.hashSchema }), metadata: c.ingestDocumentInputSchema.shape.metadata }).parse(payload);
      if (checked.doc.file_sha256 !== requested.file.sha256 || canonical(requested.metadata) !== canonical({ document_type: checked.doc.document_type, published_at: checked.doc.published_at, report_period: checked.doc.report_period })) throw new Error('Document receipt does not match requested source');
      if (canonical(data.data.chunk_ids) !== canonical(checked.chunks.map(chunk => chunk.chunk_id)) || data.data.parse_status !== checked.doc.parse_status || data.data.parse_error !== checked.doc.parse_error) throw new Error('Document receipt identity mismatch');
    } else {
      const data = c.appendContextResultSchema.parse(receipt);
      if (data.status !== 'OK') throw new Error('Invalid Context receipt');
      const row = this.db.prepare('SELECT * FROM contexts WHERE context_id=? AND company_id=?').get(data.data.context_id, company);
      if (!row) throw new Error('Context receipt target missing');
      const current = await this.checkedContext(row, company, data.data.context_id);
      const requested = z.object({ context_id: c.idSchema.optional(), session_id: c.idSchema, source_type: c.appendContextInputSchema.shape.source_type, messages: c.appendContextInputSchema.shape.messages }).parse(payload);
      if (requested.context_id !== undefined && requested.context_id !== data.data.context_id) throw new Error('Context receipt does not match requested ID');
      if (current.session_id !== requested.session_id || current.source_type !== requested.source_type || canonical(data.data.message_ids) !== canonical(requested.messages.map(m => m.message_id))) throw new Error('Context receipt identity mismatch');
      for (const message of requested.messages) {
        const actual = current.messages.find(m => m.message_id === message.message_id);
        if (!actual) throw new Error('Replayed message missing');
        const { available_at: _, ...body } = actual;
        if (canonical(body) !== canonical(message)) throw new Error('Replayed message changed');
      }
    }
    return { ...receipt, data: { ...receipt.data, reused: true } };
  }

  private async commit(company: string, principal: string, operation: string, kind: string, payload: unknown, result: unknown, files: SourceFile[], mutation: () => void): Promise<unknown> {
    for (const file of files) {
      const target = await resolveDataPath(this.root, file.path);
      const owned = this.db.prepare('SELECT content_hash FROM contexts WHERE company_id=? AND file_path=?').get(company, file.path);
      if (owned) await readVerified(this.root, file.path, c.hashSchema.parse(owned.content_hash));
      else {
        try { await lstat(target); throw new Error('Refusing to replace an unowned file'); }
        catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error; }
      }
    }
    this.db.exec('BEGIN IMMEDIATE');
    try {
      mutation();
      this.db.prepare('INSERT INTO source_operations VALUES(?,?,?,?,?,?,?)').run(company, principal, operation, kind, sha256(canonical(payload)), JSON.stringify(result), JSON.stringify(files));
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
    await this.recover();
    return result;
  }

  commitMemory(input:c.CommitMemoryInput):Promise<c.CommitMemoryResult> {
    return this.invoke(input,c.commitMemoryInputSchema,c.commitMemoryResultSchema,'write',async value=>{
      const original=await this.memories.commit(value);
      if(original.status==='OK')return original;
      if(original.status!=='PARTIAL'||original.data.outcome==='skipped')throw new Error('Unexpected Memory publication receipt');
      const report=await this.indexes.syncMemory(value.subject.id,original.data.memory_id,original.data.version,'all');
      if(!report.error&&report.checked===2&&report.available===2){const {error:_,...published}=original;return {...published,status:'OK',data:{...original.data,recovery:'none'}};}
      return {...original,error:{code:report.error?.code??'INCONSISTENT_STORAGE',message:report.error?.message??'Published; index readiness could not be verified',retryable:false}};
    });
  }

  rebuildIndexes(input:c.RebuildIndexesInput):Promise<c.RebuildIndexesResult> {
    return this.invoke(input,c.rebuildIndexesInputSchema,c.rebuildIndexesResultSchema,'rebuild_indexes',async value=>{
      const report=await this.indexes.rebuild(value.subject.id,value.scope);
      const data={checked:report.checked,rebuilt:report.rebuilt,warnings:report.warnings};
      if(!report.error&&report.available===report.checked&&report.warnings.length===0)return {request_id:value.request_id,status:'OK',data};
      if(report.available===0&&(report.error||report.warnings.length>0))return {request_id:value.request_id,status:'ERROR',error:{code:report.error?.code??'INCONSISTENT_STORAGE',message:report.error?.message??report.warnings.join('; '),retryable:false}};
      return {request_id:value.request_id,status:'PARTIAL',data,error:{code:report.error?.code??'INCONSISTENT_STORAGE',message:report.error?.message??(report.warnings.join('; ')||'Index rebuild incomplete'),retryable:false}};
    });
  }

  getMemory(input:c.GetMemoryInput):Promise<c.GetMemoryResult> {
    return this.invoke(input,c.getMemoryInputSchema,c.getMemoryResultSchema,'read',value=>this.memories.get(value));
  }

  private async completeDocumentIndexing(company:string,raw:unknown):Promise<c.IngestDocumentResult> {
    const receipt=c.ingestDocumentResultSchema.parse(raw);
    if(receipt.status==='OK')await this.indexes.syncDocument(company,receipt.data.document_id,'all');
    return receipt;
  }

  ingestDocument(input: c.IngestDocumentInput): Promise<c.IngestDocumentResult> {
    return this.invoke(input, c.ingestDocumentInputSchema, c.ingestDocumentResultSchema, 'write', async value => {
      const company = value.subject.id, principal = value.auth.principal_id;
      if (/[\\/]/.test(value.file.filename)) throw failure('INVALID_INPUT', 'INVALID_INPUT', 'Filename must be a base name');
      try { await resolveDataPath(this.root, value.file.filename); } catch { throw failure('INVALID_INPUT', 'INVALID_INPUT', 'Unsafe filename'); }
      if (sha256(value.file.content) !== value.file.sha256) throw failure('INVALID_INPUT', 'INVALID_INPUT', 'File SHA256 mismatch');
      const payload = { subject: value.subject, actor: { principal_id: principal, actor_type: value.auth.actor_type }, file: { filename: value.file.filename, sha256: value.file.sha256 }, metadata: value.metadata };
      const previous = await this.replay(company, principal, value.operation_id, 'document', payload);
      if (previous) return this.completeDocumentIndexing(company,{ ...z.object({}).passthrough().parse(previous), request_id: value.request_id });
      const duplicates = this.db.prepare('SELECT document_id FROM documents WHERE company_id=? AND file_sha256=?').all(company, value.file.sha256);
      if (duplicates.length > 1) throw new Error('Ambiguous legacy duplicate documents; explicit reconciliation required');
      if (duplicates.length) {
        const checked = await this.verifyDocument(company, c.idSchema.parse(duplicates[0]!.document_id));
        if (canonical(value.metadata) !== canonical({ document_type: checked.doc.document_type, published_at: checked.doc.published_at, report_period: checked.doc.report_period })) throw failure('INVALID_INPUT', 'INVALID_INPUT', 'Same file has conflicting business metadata');
        const status = checked.doc.parse_status;
        const receipt = c.ingestDocumentResultSchema.parse({ request_id: value.request_id, status: status === 'completed' ? 'OK' : 'PARTIAL', data: { document_id: checked.doc.document_id, chunk_ids: checked.chunks.map(chunk => chunk.chunk_id), parse_status: status, parse_error: checked.doc.parse_error, reused: true }, ...(status === 'completed' ? {} : { error: { code: 'SOURCE_UNAVAILABLE', message: checked.doc.parse_error ?? 'Existing source still awaiting parser', retryable: false } }) });
        return this.completeDocumentIndexing(company,await this.commit(company, principal, value.operation_id, 'document', payload, receipt, [], () => {}));
      }
      const documentId = id('doc'), now = new Date().toISOString();
      const extension = /\.(md|txt)$/i.exec(value.file.filename)?.[1]?.toLowerCase();
      let text: string | null = null, parseError: string | null = null;
      if (extension) {
        try { text = new TextDecoder('utf-8', { fatal: true }).decode(value.file.content); if (!text.trim()) throw new Error('empty'); }
        catch { text = null; parseError = 'Text must be nonempty valid UTF-8'; }
      }
      const status = text !== null ? 'completed' : parseError ? 'failed' : 'pending';
      const points = text === null ? [] : Array.from(text);
      const chunks: { id: string; content: string }[] = [];
      for (let i = 0; i < points.length; i += 1600) chunks.push({ id: id('chk'), content: points.slice(i, i + 1600).join('') });
      const original = `companies/${company}/documents/originals/${documentId}.bin`;
      const parsed = text === null ? null : `companies/${company}/documents/parsed/${documentId}.md`;
      const files = [sourceFile(original, value.file.content)];
      if (parsed && text !== null) files.push(sourceFile(parsed, text));
      const data = { document_id: documentId, chunk_ids: chunks.map(chunk => chunk.id), parse_status: status, parse_error: parseError, reused: false };
      const receipt = c.ingestDocumentResultSchema.parse({ request_id: value.request_id, status: status === 'completed' ? 'OK' : 'PARTIAL', data, ...(status === 'completed' ? {} : { error: { code: 'SOURCE_UNAVAILABLE', message: parseError ?? 'Binary parser not configured; original preserved', retryable: false } }) });
      return this.completeDocumentIndexing(company,await this.commit(company, principal, value.operation_id, 'document', payload, receipt, files, () => {
        this.db.prepare('INSERT INTO documents(document_id,company_id,filename,document_type,published_at,report_period,original_path,parsed_path,file_sha256,parse_status,parse_error,parser_version,uploaded_at,parsed_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
          .run(documentId, company, value.file.filename, value.metadata.document_type, value.metadata.published_at, value.metadata.report_period, original, parsed, value.file.sha256, status, parseError, extension ? 'utf8-codepoints-1600-v1' : null, now, text === null ? null : now);
        chunks.forEach((chunk, index) => this.db.prepare('INSERT INTO document_chunks(chunk_id,document_id,chunk_index,content,chunk_hash) VALUES(?,?,?,?,?)').run(chunk.id, documentId, index, chunk.content, sha256(chunk.content)));
        this.db.prepare('UPDATE documents SET chunk_manifest_json=? WHERE document_id=?').run(JSON.stringify(chunks.map((chunk,index) => ({ id: chunk.id, index, hash: sha256(chunk.content) }))), documentId);
      }));
    });
  }

  private async readContext(row: { file_path: string; content_hash: string }): Promise<ContextFile> {
    const bytes = await readVerified(this.root, row.file_path, row.content_hash);
    const text = bytes.toString('utf8');
    const match = /^---\n([\s\S]*?)\n---\n$/.exec(text);
    if (!match) throw new Error('Invalid Context file');
    const yaml = parseDocument(match[1]!, { schema: 'core', uniqueKeys: true });
    if (yaml.errors.length || yaml.warnings.length) throw new Error('Invalid Context YAML');
    return contextFile.parse(yaml.toJS({ maxAliasCount: 0 }));
  }

  private async checkedContext(row: object, company: string, contextId: string): Promise<ContextFile> {
    const metadata = z.object({ file_path: z.string(), content_hash: c.hashSchema }).parse(row);
    if (metadata.file_path !== `companies/${company}/contexts/${contextId}.md`) throw new Error('Noncanonical Context path');
    const context = await this.readContext(metadata);
    if (context.context_id !== contextId || context.company_id !== company) throw new Error('Context identity mismatch');
    return context;
  }

  private async verifyFileOwnership(company: string, files: SourceFile[]): Promise<void> {
    for (const file of files) {
      await resolveDataPath(this.root, file.path);
      const contexts = this.db.prepare('SELECT context_id,content_hash FROM contexts WHERE company_id=? AND file_path=?').all(company, file.path);
      const documents = this.db.prepare('SELECT document_id,original_path,parsed_path,file_sha256 FROM documents WHERE company_id=? AND (original_path=? OR parsed_path=?)').all(company, file.path, file.path);
      if (contexts.length + documents.length !== 1) throw new Error('Source file must have exactly one owner');
      if (contexts.length) {
        const row = contexts[0]!;
        if (file.path !== `companies/${company}/contexts/${c.idSchema.parse(row.context_id)}.md` || row.content_hash !== file.hash) throw new Error('Context manifest ownership mismatch');
      } else {
        const row = documents[0]!, docId = c.idSchema.parse(row.document_id);
        const original = file.path === `companies/${company}/documents/originals/${docId}.bin`;
        const parsed = file.path === `companies/${company}/documents/parsed/${docId}.md`;
        if ((!original && !parsed) || (original && row.file_sha256 !== file.hash)) throw new Error('Document manifest ownership mismatch');
      }
    }
  }

  private async verifyDocument(company: string, documentId: string) {
    const doc = z.object({ document_id: c.idSchema, company_id: c.idSchema, document_type: c.ingestDocumentInputSchema.shape.metadata.shape.document_type, published_at: c.utcSchema.nullable(), report_period: c.reportPeriodSchema.nullable(), original_path: z.string(), parsed_path: z.string().nullable(), file_sha256: c.hashSchema, parse_status: z.enum(['completed','pending','failed']), parse_error: z.string().nullable(), uploaded_at: c.utcSchema, parsed_at: c.utcSchema.nullable(), parser_version: z.string().nullable(), chunk_manifest_json: z.string().nullable() }).parse(this.db.prepare('SELECT * FROM documents WHERE company_id=? AND document_id=?').get(company, documentId));
    if (doc.original_path !== `companies/${company}/documents/originals/${documentId}.bin` || (doc.parsed_path !== null && doc.parsed_path !== `companies/${company}/documents/parsed/${documentId}.md`)) throw new Error('Noncanonical document path');
    const original = await readVerified(this.root, doc.original_path, doc.file_sha256);
    const chunks = z.array(z.object({ chunk_id: c.idSchema, chunk_index: z.number().int().nonnegative(), content: z.string(), chunk_hash: c.hashSchema.nullable(), page_start: z.number().nullable(), section: z.string().nullable() })).parse(this.db.prepare('SELECT * FROM document_chunks WHERE document_id=? ORDER BY chunk_index').all(documentId));
    const originalReceipt = this.db.prepare("SELECT result_json FROM source_operations WHERE company_id=? AND kind='document' AND json_extract(result_json,'$.data.document_id')=? ORDER BY rowid LIMIT 1").get(company, documentId);
    if (!originalReceipt) throw new Error('Document lacks original identity receipt');
    const receipt = c.ingestDocumentResultSchema.parse(JSON.parse(z.string().parse(originalReceipt.result_json)));
    if (receipt.status !== 'OK' && receipt.status !== 'PARTIAL') throw new Error('Invalid document receipt');
    if (receipt.data.parse_status !== doc.parse_status || receipt.data.parse_error !== doc.parse_error) throw new Error('Document parsing state differs from original receipt');
    if (canonical(receipt.data.chunk_ids) !== canonical(chunks.map(chunk => chunk.chunk_id))) throw new Error('Chunk ID/order differs from original receipt');
    let texts: string[] = [];
    if (doc.parse_status === 'completed') {
      if (!doc.parsed_path || !doc.parsed_at || doc.parser_version !== 'utf8-codepoints-1600-v1' || doc.parse_error !== null) throw new Error('Unverifiable parser state');
      const text = new TextDecoder('utf-8', { fatal: true }).decode(original);
      if (!text.trim()) throw new Error('Invalid parsed text');
      await readVerified(this.root, doc.parsed_path, sha256(text));
      const points = Array.from(text);
      for (let i = 0; i < points.length; i += 1600) texts.push(points.slice(i, i + 1600).join(''));
    } else if (doc.parsed_path !== null || doc.parsed_at !== null || chunks.length || (doc.parse_status === 'failed') !== (doc.parse_error !== null)) throw new Error('Unparsed source has inconsistent state');
    if (texts.length !== chunks.length) throw new Error('Chunk count differs from original text');
    const manifest = chunks.map((chunk,index) => {
      const hash = sha256(texts[index]!);
      if (chunk.chunk_index !== index || chunk.content !== texts[index] || (chunk.chunk_hash !== null && chunk.chunk_hash !== hash)) throw new Error('Chunk identity/content/hash mismatch');
      return { id: chunk.chunk_id, index, hash };
    });
    if (doc.chunk_manifest_json !== null && canonical(JSON.parse(doc.chunk_manifest_json)) !== canonical(manifest)) throw new Error('Chunk manifest mismatch');
    // Legacy rows: establish baseline only after original bytes, parser, IDs and order all verify.
    if (doc.chunk_manifest_json === null || chunks.some(chunk => chunk.chunk_hash === null)) {
      this.db.exec('BEGIN IMMEDIATE');
      try {
        manifest.forEach(chunk => this.db.prepare('UPDATE document_chunks SET chunk_hash=? WHERE chunk_id=?').run(chunk.hash, chunk.id));
        this.db.prepare('UPDATE documents SET chunk_manifest_json=? WHERE document_id=?').run(JSON.stringify(manifest), documentId);
        this.db.exec('COMMIT');
      } catch (error) { this.db.exec('ROLLBACK'); throw error; }
    }
    return { doc, chunks };
  }

  appendContext(input: c.AppendContextInput): Promise<c.AppendContextResult> {
    return this.invoke(input, c.appendContextInputSchema, c.appendContextResultSchema, 'write', async value => {
      const company = value.subject.id, principal = value.auth.principal_id;
      const payload = { subject: value.subject, actor: { principal_id: principal, actor_type: value.auth.actor_type }, session_id: value.session_id, context_id: value.context_id, source_type: value.source_type, messages: value.messages };
      const previous = await this.replay(company, principal, value.operation_id, 'context', payload);
      if (previous) return { ...z.object({}).passthrough().parse(previous), request_id: value.request_id };
      if (new Set(value.messages.map(message => message.message_id)).size !== value.messages.length) throw failure('INVALID_INPUT', 'INVALID_INPUT', 'Duplicate message IDs');
      const now = new Date().toISOString(), contextId = value.context_id ?? id('ctx');
      const aliases = this.db.prepare('SELECT context_id FROM contexts WHERE lower(context_id)=lower(?) AND context_id<>?').all(contextId, contextId);
      if (aliases.length) throw failure('INVALID_INPUT', 'INVALID_INPUT', 'Context ID has a case-insensitive alias');
      const row = this.db.prepare('SELECT * FROM contexts WHERE context_id=?').get(contextId);
      let stored: ContextFile = { context_id: contextId, company_id: company, session_id: value.session_id, source_type: value.source_type, messages: [] };
      if (row) {
        if (row.company_id !== company) throw failure('FORBIDDEN', 'FORBIDDEN', 'Context belongs to another company');
        stored = await this.checkedContext(row, company, contextId);
        if (stored.context_id !== contextId || stored.company_id !== company) throw new Error('Context identity mismatch');
        if (stored.session_id !== value.session_id || stored.source_type !== value.source_type) throw failure('INVALID_INPUT', 'INVALID_INPUT', 'Context session/source binding mismatch');
      }
      let added = 0;
      for (const message of value.messages) {
        for (const ref of message.source_refs) if ((await this.source(company, ref, null)).status !== 'FOUND') throw failure('INVALID_INPUT', 'INVALID_INPUT', 'Message evidence source unavailable');
        const old = stored.messages.find(existing => existing.message_id === message.message_id);
        if (old) {
          const { available_at: _, ...original } = old;
          if (canonical(original) !== canonical(message)) throw failure('ERROR', 'IDEMPOTENCY_CONFLICT', 'Message ID already has different content');
        } else { stored.messages.push({ ...message, available_at: now }); added++; }
      }
      const path = `companies/${company}/contexts/${contextId}.md`;
      const text = `---\n${stringify(stored, { schema: 'core', aliasDuplicateObjects: false, lineWidth: 0 })}---\n`;
      const receipt = c.appendContextResultSchema.parse({ request_id: value.request_id, status: 'OK', data: { context_id: contextId, message_ids: value.messages.map(message => message.message_id), reused: added === 0 } });
      return this.commit(company, principal, value.operation_id, 'context', payload, receipt, added ? [sourceFile(path, text)] : [], () => {
        if (!row) this.db.prepare('INSERT INTO contexts VALUES(?,?,?,?,?,?,?,?)').run(contextId, company, value.session_id, value.source_type, path, now, now, sha256(text));
        else if (added) this.db.prepare('UPDATE contexts SET content_hash=?,updated_at=? WHERE context_id=?').run(sha256(text), now, contextId);
      });
    });
  }

  private async source(company: string, ref: c.SourceRef, asOf: string | null): Promise<z.infer<typeof c.sourceResolutionSchema>> {
    const missing = (reason: string) => ({ status: 'MISSING' as const, ref, reason });
    const unavailable = () => ({ status: 'UNAVAILABLE_AS_OF' as const, ref, reason: 'Source was not available at the requested system time' });
    if (ref.type === 'document_chunk') {
      const raw = this.db.prepare('SELECT * FROM documents WHERE document_id=?').get(ref.document_id);
      if (!raw) return missing('Document not registered');
      if (raw.company_id !== company) throw failure('FORBIDDEN', 'FORBIDDEN', 'Source outside selected company');
      const docTime = z.object({ uploaded_at: c.utcSchema, parsed_at: c.utcSchema.nullable() }).parse(raw);
      if (asOf && (docTime.uploaded_at > asOf || (docTime.parsed_at && docTime.parsed_at > asOf))) return unavailable();
      const { doc, chunks } = await this.verifyDocument(company, ref.document_id);
      const chunk = chunks.find(chunk => chunk.chunk_id === ref.chunk_id);
      if (!chunk) return missing('Chunk not registered under document');
      if (!doc.parsed_path || !doc.parsed_at) throw new Error('Chunk belongs to unparsed document');
      return { status: 'FOUND', evidence: c.sourceEvidenceSchema.parse({ ref, company_id: company, available_at: doc.parsed_at, text: chunk.content, relative_path: doc.parsed_path, page: chunk.page_start ?? null, section: chunk.section ?? null }) };
    }
    const row = this.db.prepare('SELECT * FROM contexts WHERE context_id=?').get(ref.context_id);
    if (!row) return missing('Context not registered');
    if (row.company_id !== company) throw failure('FORBIDDEN', 'FORBIDDEN', 'Source outside selected company');
    if (asOf && c.utcSchema.parse(row.created_at) > asOf) return unavailable();
    const context = await this.checkedContext(row, company, ref.context_id);
    if (context.context_id !== ref.context_id || context.company_id !== company) throw new Error('Context identity mismatch');
    const message = context.messages.find(message => message.message_id === ref.message_id);
    if (!message) return missing('Message not registered');
    if (asOf && message.available_at > asOf) return unavailable();
    return { status: 'FOUND', evidence: { ref, company_id: company, available_at: message.available_at, text: message.body, relative_path: z.string().parse(row.file_path), page: null, section: `message:${message.message_id}` } };
  }

  resolveSources(input: c.ResolveSourcesInput): Promise<c.ResolveSourcesResult> {
    return this.invoke(input, c.resolveSourcesInputSchema, c.resolveSourcesResultSchema, 'read', async value => {
      const sources = [];
      for (const ref of value.source_refs) sources.push(await this.source(value.subject.id, ref, value.as_of));
      const found = sources.filter(source => source.status === 'FOUND').length;
      if (!found) throw failure('NO_MATCH', 'NO_MATCH', 'No source available in this scope and time');
      return { request_id: value.request_id, status: found === sources.length ? 'OK' : 'PARTIAL', data: { sources }, ...(found === sources.length ? {} : { error: { code: 'SOURCE_UNAVAILABLE', message: 'Some references unavailable', retryable: false } }) };
    });
  }

  /** Read-only, authority-checked provenance attributes for research prompts. */
  describeSourceRefs(input: c.ResolveSourcesInput) {
    const detail = z.object({ ref: c.sourceRefSchema, source_type: z.string(), role: z.string().nullable(), occurred_at: c.utcSchema.nullable(), available_at: c.utcSchema, document_type: z.string().nullable(), report_period: c.reportPeriodSchema.nullable() }).strict();
    const result = c.resultSchema(z.object({ details: z.array(detail) }).strict());
    return this.invoke(input, c.resolveSourcesInputSchema, result, 'read', async value => {
      const details = [];
      for (const ref of value.source_refs) {
        const resolved = await this.source(value.subject.id, ref, value.as_of);
        if (resolved.status !== 'FOUND') throw failure('ERROR', 'SOURCE_UNAVAILABLE', 'Provenance source unavailable');
        if (ref.type === 'document_chunk') {
          const row = this.db.prepare('SELECT document_type,report_period FROM documents WHERE company_id=? AND document_id=?').get(value.subject.id, ref.document_id);
          if (!row) throw failure('ERROR', 'INCONSISTENT_STORAGE', 'Document provenance missing');
          details.push({ ref, source_type: 'document', role: null, occurred_at: null, available_at: resolved.evidence.available_at, document_type: z.string().parse(row.document_type), report_period: c.reportPeriodSchema.nullable().parse(row.report_period) });
        } else {
          const row = this.db.prepare('SELECT * FROM contexts WHERE company_id=? AND context_id=?').get(value.subject.id, ref.context_id);
          if (!row) throw failure('ERROR', 'INCONSISTENT_STORAGE', 'Context provenance missing');
          const context = await this.checkedContext(row, value.subject.id, ref.context_id);
          const message = context.messages.find(item => item.message_id === ref.message_id);
          if (!message) throw failure('ERROR', 'INCONSISTENT_STORAGE', 'Context message provenance missing');
          details.push({ ref, source_type: context.source_type, role: message.role, occurred_at: message.occurred_at, available_at: message.available_at, document_type: null, report_period: null });
        }
      }
      return { request_id: value.request_id, status: 'OK', data: { details } };
    });
  }

  /** Internal research-session replay lookup; verifies the recorded operation against its authoritative Context file. */
  getRecordedResearchSession(input: { request_id: string; subject: c.Subject; auth: c.AuthContext; operation_id: string; context_identity: string; receipt_digest?: string; session_id: string; user_message_id: string; assistant_message_id: string; occurred_at: string; query_text: string; user_source_refs: c.SourceRef[]; human_feedback?: { message_id: string; body: string; source_refs?: c.SourceRef[] } }) {
    const digest = z.string().regex(/^[a-f0-9]{40}$/);
    const schema = z.object({ request_id: c.idSchema, subject: c.subjectSchema, auth: c.authContextSchema, operation_id: c.idSchema, context_identity: digest, receipt_digest: digest.optional(), session_id: c.idSchema, user_message_id: c.idSchema, assistant_message_id: c.idSchema, occurred_at: c.utcSchema, query_text: z.string().min(1), user_source_refs: z.array(c.sourceRefSchema), human_feedback: z.object({ message_id: c.idSchema, body: z.string().min(1), source_refs: z.array(c.sourceRefSchema).optional() }).strict().optional() }).strict();
    const result = c.resultSchema(z.object({ context_result: c.appendContextResultSchema, answer: z.string(), assistant_source_refs: z.array(c.sourceRefSchema) }).strict());
    return this.invoke(input, schema, result, 'write', async value => {
      const rows = this.db.prepare('SELECT company_id,principal_id,kind,result_json FROM source_operations WHERE operation_id=?').all(value.operation_id);
      if (!rows.length) throw failure('NO_MATCH', 'NO_MATCH', 'Research session operation not recorded');
      if (rows.some(row => row.company_id !== value.subject.id || row.principal_id !== value.auth.principal_id)) throw failure('FORBIDDEN', 'FORBIDDEN', 'Research session belongs to another company or actor');
      if (rows.length !== 1 || rows[0]!.kind !== 'context') throw failure('ERROR', 'IDEMPOTENCY_CONFLICT', 'Operation ID belongs to a different source action');
      const recorded = c.appendContextResultSchema.parse(JSON.parse(z.string().parse(rows[0]!.result_json)));
      if (recorded.status !== 'OK') throw failure('ERROR', 'INCONSISTENT_STORAGE', 'Recorded research receipt is invalid');
      const expectedPrefix = `research_${value.context_identity}_`;
      if (!recorded.data.context_id.startsWith(expectedPrefix)) throw failure('ERROR', 'IDEMPOTENCY_CONFLICT', 'Recorded research operation has different query identity or lacks verifiable citation binding');
      if (value.receipt_digest && recorded.data.context_id !== `${expectedPrefix}${value.receipt_digest}`) throw failure('ERROR', 'IDEMPOTENCY_CONFLICT', 'Research recovery citation mapping differs from the recorded receipt');
      const contextId = recorded.data.context_id;
      const contextRow = this.db.prepare('SELECT * FROM contexts WHERE company_id=? AND context_id=?').get(value.subject.id, contextId);
      if (!contextRow) throw failure('ERROR', 'INCONSISTENT_STORAGE', 'Recorded research Context is missing');
      const context = await this.checkedContext(contextRow, value.subject.id, contextId);
      if (context.messages.length !== (value.human_feedback ? 3 : 2) || context.source_type !== 'research_record') throw failure('ERROR', 'IDEMPOTENCY_CONFLICT', 'Recorded Context is not the expected research transcript');
      const user = context.messages[0]!, assistant = context.messages[1]!;
      if (user.message_id !== value.user_message_id || user.role !== 'user' || assistant.message_id !== value.assistant_message_id || assistant.role !== 'assistant') throw failure('ERROR', 'IDEMPOTENCY_CONFLICT', 'Research message identity changed');
      const payload = { subject: value.subject, actor: { principal_id: value.auth.principal_id, actor_type: value.auth.actor_type }, session_id: value.session_id, context_id: contextId, source_type: 'research_record', messages: [
        { message_id: user.message_id, role: user.role, body: value.query_text, occurred_at: value.occurred_at, source_refs: value.user_source_refs },
        { message_id: assistant.message_id, role: assistant.role, body: assistant.body, occurred_at: value.occurred_at, source_refs: assistant.source_refs },
        ...(value.human_feedback ? [{ message_id: value.human_feedback.message_id, role: 'user' as const, body: value.human_feedback.body, occurred_at: value.occurred_at, source_refs: value.human_feedback.source_refs ?? [] }] : []),
      ] };
      const replayed = c.appendContextResultSchema.parse(await this.replay(value.subject.id, value.auth.principal_id, value.operation_id, 'context', payload));
      if (replayed.status !== 'OK' || replayed.data.context_id !== contextId) throw failure('ERROR', 'INCONSISTENT_STORAGE', 'Research Context replay could not be verified');
      return { request_id: value.request_id, status: 'OK', data: { context_result: { ...replayed, request_id: value.request_id }, answer: assistant.body, assistant_source_refs: assistant.source_refs } };
    });
  }

  /** D12 read-only locator. References still require a separate resolveSources authority check. */
  locateSourceRefs(input: { request_id: string; subject: c.Subject; auth: c.AuthContext; filter: c.RetrievalFilter }) {
    const schema = z.object({ request_id: c.idSchema, subject: c.subjectSchema, auth: c.authContextSchema, filter: c.retrievalFilterSchema }).strict();
    const result = c.resultSchema(z.object({ refs: z.array(c.sourceRefSchema), warnings: z.array(z.string()) }).strict());
    return this.invoke(input, schema, result, 'read', async value => {
      const filter = value.filter;
      if (filter.mode !== 'read' || filter.company_id !== value.subject.id || filter.hard_filters.company_id !== value.subject.id) throw failure('FORBIDDEN', 'FORBIDDEN', 'Source scope differs from authorized company');
      const supported = new Set(['report_periods']);
      if (filter.condition_origins.some(origin => origin.explicit && !supported.has(origin.field))) throw failure('INVALID_INPUT', 'INVALID_INPUT', 'Explicit Memory condition cannot be mapped to source metadata');
      const parsedQuery = parseRetrievalQueryText(filter.query_text);
      if (parsedQuery.invalid) throw failure('INVALID_INPUT', 'INVALID_INPUT', 'Source query contains an ambiguous restriction');
      const query = normalizeIndexText(parsedQuery.residual).trim().replace(/^(?:请问|请查询|请说明)/u, '').replace(/(?:是多少|是什么|怎么样|如何|情况|吗|呢)?[？?。]?$/u, '').trim();
      if (!query) throw failure('INVALID_INPUT', 'INVALID_INPUT', 'Source fallback requires searchable terms');
      const company = value.subject.id;
      const documents = this.db.prepare("SELECT document_id,report_period,uploaded_at,parsed_at FROM documents WHERE company_id=? AND parse_status='completed' ORDER BY document_id").all(company);
      const eligible: string[] = [];
      for (const row of documents) {
        const doc = z.object({ document_id: c.idSchema, report_period: c.reportPeriodSchema.nullable(), uploaded_at: c.utcSchema, parsed_at: c.utcSchema.nullable() }).parse(row);
        if (filter.as_of && (doc.uploaded_at > filter.as_of || !doc.parsed_at || doc.parsed_at > filter.as_of)) continue;
        if (filter.conditional_filters.report_periods && (!doc.report_period || !filter.conditional_filters.report_periods.includes(doc.report_period))) continue;
        eligible.push(doc.document_id);
      }
      const ranked = await this.indexes.rankDocumentFts(company, eligible, query);
      const refs: c.SourceRef[] = ranked.matches.map(item => ({ type: 'document_chunk', ...item }));
      if (!filter.conditional_filters.report_periods) {
        const contexts = this.db.prepare('SELECT context_id,file_path,content_hash,created_at FROM contexts WHERE company_id=? ORDER BY context_id').all(company);
        for (const raw of contexts) {
          const row = z.object({ context_id: c.idSchema, file_path: z.string(), content_hash: c.hashSchema, created_at: c.utcSchema }).parse(raw);
          if (filter.as_of && row.created_at > filter.as_of) continue;
          const context = await this.checkedContext(row, company, row.context_id);
          for (const message of context.messages) {
            if (filter.as_of && message.available_at > filter.as_of) continue;
            if (message.role !== 'user' || context.source_type === 'synthetic_conversation' || (context.context_id.startsWith('research_') && message.message_id === context.messages[0]?.message_id)) continue;
            if (normalizeIndexText(message.body).includes(query)) refs.push({ type: 'context_message', context_id: row.context_id, message_id: message.message_id });
          }
        }
      }
      const data = { refs, warnings: ranked.missing.length ? ['Document FTS binding incomplete'] : [] };
      if (ranked.missing.length) return { request_id: value.request_id, status: 'PARTIAL', data, error: { code: 'SOURCE_UNAVAILABLE', message: 'Document FTS binding incomplete', retryable: false } };
      if (!refs.length) throw failure('NO_MATCH', 'NO_MATCH', 'No source evidence matched');
      return { request_id: value.request_id, status: 'OK', data };
    });
  }

  /** Internal, authorized Context trust lookup; all recursion stays inside one read gate. */
  resolveContextTrust(input: c.ResolveSourcesInput): Promise<ContextTrustResult> {
    return this.invoke(input, contextTrustInput, contextTrustResultSchema, 'read', async value => {
      const company = value.subject.id;
      let visitedCount = 0;
      const walk = async (ref: c.SourceRef, active: Set<string>, depth: number): Promise<c.SourceRef[]> => {
        if (++visitedCount > 64 || depth > 8) throw failure('ERROR', 'SOURCE_UNAVAILABLE', 'Context evidence graph exceeds limit');
        const key = canonical(ref);
        if (active.has(key)) throw failure('ERROR', 'SOURCE_UNAVAILABLE', 'Context evidence cycle');
        const resolved = await this.source(company, ref, value.as_of);
        if (resolved.status !== 'FOUND') throw failure('ERROR', 'SOURCE_UNAVAILABLE', 'Context backing source unavailable');
        if (ref.type === 'document_chunk') return [ref];
        const row = this.db.prepare('SELECT * FROM contexts WHERE context_id=?').get(ref.context_id);
        if (!row) throw failure('ERROR', 'SOURCE_UNAVAILABLE', 'Context missing');
        const context = await this.checkedContext(row, company, ref.context_id);
        const message = context.messages.find(item => item.message_id === ref.message_id);
        if (!message) throw failure('ERROR', 'SOURCE_UNAVAILABLE', 'Context message missing');
        if (context.context_id.startsWith('research_') && message.message_id === context.messages[0]?.message_id) return [];
        if (message.role === 'user' && context.source_type !== 'synthetic_conversation') return [ref];
        active.add(key);
        try {
          const result: c.SourceRef[] = [];
          for (const item of message.source_refs) result.push(...await walk(item, active, depth + 1));
          return [...new Map(result.map(item => [canonical(item), item])).values()];
        } finally { active.delete(key); }
      };
      const records = [];
      for (const ref of value.source_refs) {
        if (ref.type !== 'context_message') continue;
        const resolved = await this.source(company, ref, value.as_of);
        if (resolved.status !== 'FOUND') throw failure('ERROR', 'SOURCE_UNAVAILABLE', 'Context unavailable');
        const row = this.db.prepare('SELECT * FROM contexts WHERE context_id=?').get(ref.context_id);
        if (!row) throw failure('ERROR', 'SOURCE_UNAVAILABLE', 'Context missing');
        const context = await this.checkedContext(row, company, ref.context_id);
        const message = context.messages.find(item => item.message_id === ref.message_id);
        if (!message) throw failure('ERROR', 'SOURCE_UNAVAILABLE', 'Context message missing');
        records.push({ ref, evidence: resolved.evidence, role: message.role, source_type: context.source_type, independent_refs: await walk(ref, new Set(), 0) });
      }
      return { request_id: value.request_id, status: 'OK', data: { records } };
    });
  }
}
