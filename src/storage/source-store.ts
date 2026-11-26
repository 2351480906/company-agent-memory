import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { parseDocument, stringify } from 'yaml';
import { z } from 'zod';
import * as c from '../domain/contracts.js';
import type { MemoryStorage } from '../domain/ports.js';
import { canonical, materializeFile, readVerified, sha256, sourceFile, sourceFileSchema, type SourceFile } from './source-files.js';
import { resolveDataPath } from './paths.js';

const roots = new Set<string>();
const requestHeader = z.object({ request_id: c.idSchema, subject: c.subjectSchema }).passthrough();
const storedMessage = c.appendContextInputSchema.shape.messages.element.extend({ available_at: c.utcSchema });
const contextFile = z.object({ context_id: c.idSchema, company_id: c.idSchema, session_id: c.idSchema, source_type: c.appendContextInputSchema.shape.source_type, messages: z.array(storedMessage) }).strict();
type ContextFile = z.infer<typeof contextFile>;
type FailureStatus = 'ERROR' | 'INVALID_INPUT' | 'FORBIDDEN' | 'UNSUPPORTED_SUBJECT' | 'NO_MATCH';
class SourceError extends Error {
  constructor(readonly status: FailureStatus, readonly code: z.infer<typeof c.errorCodeSchema>, message: string) { super(message); }
}
const failure = (status: FailureStatus, code: z.infer<typeof c.errorCodeSchema>, message: string) => new SourceError(status, code, message);
const id = (prefix: string) => `${prefix}_${randomUUID().replaceAll('-', '')}`;

/** Trusted runtime adapter, one service per root. DB ownership transfers to this service. */
export class SourceStorage implements Pick<MemoryStorage, 'ingestDocument' | 'appendContext' | 'resolveSources'> {
  private tail: Promise<unknown> = Promise.resolve();
  private closed = false;
  private constructor(readonly root: string, readonly db: DatabaseSync) {}

  static async open(root: string, db: DatabaseSync): Promise<SourceStorage> {
    const key = process.platform === 'win32' ? resolve(root).toLowerCase() : resolve(root);
    const databasePath = z.string().parse(db.prepare('PRAGMA database_list').all().find(row => row.name === 'main')?.file);
    const expectedPath = join(key, 'memory.db');
    if ((process.platform === 'win32' ? databasePath.toLowerCase() : databasePath) !== expectedPath) throw new Error('Source database must be root/memory.db');
    if (roots.has(key)) throw new Error('Source root already open in this process');
    roots.add(key);
    const store = new SourceStorage(key, db);
    try { await resolveDataPath(key, 'companies'); await store.recover(); return store; }
    catch (error) { store.close(); throw error; }
  }

  close(): void {
    if (!this.closed) { this.db.close(); roots.delete(this.root); this.closed = true; }
  }

  private async recover(): Promise<void> {
    for (const row of this.db.prepare('SELECT rowid,company_id,files_json FROM source_operations WHERE files_json IS NOT NULL ORDER BY rowid').all()) {
      const company = c.idSchema.parse(row.company_id);
      const files = z.array(sourceFileSchema).parse(JSON.parse(z.string().parse(row.files_json)));
      for (const file of files) await materializeFile(this.root, company, file);
      this.db.prepare('UPDATE source_operations SET files_json=NULL WHERE rowid=?').run(row.rowid!);
    }
  }

  private invoke<T extends z.ZodType, R extends z.ZodType>(raw: unknown, schema: T, result: R, capability: 'read' | 'write', fn: (input: z.infer<T>) => Promise<unknown>): Promise<z.infer<R>> {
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
        try { await this.recover(); } catch { throw failure('ERROR', 'INCONSISTENT_STORAGE', 'Source recovery required'); }
        return result.parse(await fn(input));
      } catch (error) {
        const known = error instanceof SourceError ? error : failure('ERROR', 'INCONSISTENT_STORAGE', 'Source persistence or integrity check failed');
        return result.parse({ request_id: requestId, status: known.status, error: { code: known.code, message: known.message, retryable: false } });
      }
    };
    const next = this.tail.then(execute, execute);
    this.tail = next.catch(() => undefined);
    return next;
  }

  private replay(company: string, principal: string, operation: string, kind: string, payload: unknown): unknown | undefined {
    const row = this.db.prepare('SELECT kind,payload_hash,result_json FROM source_operations WHERE company_id=? AND principal_id=? AND operation_id=?').get(company, principal, operation);
    if (!row) return undefined;
    if (row.kind !== kind || row.payload_hash !== sha256(canonical(payload))) throw failure('ERROR', 'IDEMPOTENCY_CONFLICT', 'Operation ID already used with different content');
    const receipt = z.object({ request_id: c.idSchema, status: z.enum(['OK', 'PARTIAL']), data: z.object({ reused: z.boolean() }).passthrough(), error: c.errorSchema.optional() }).parse(JSON.parse(z.string().parse(row.result_json)));
    return { ...receipt, data: { ...receipt.data, reused: true } };
  }

  private async commit(company: string, principal: string, operation: string, kind: string, payload: unknown, result: unknown, files: SourceFile[], mutation: () => void): Promise<unknown> {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      mutation();
      this.db.prepare('INSERT INTO source_operations VALUES(?,?,?,?,?,?,?)').run(company, principal, operation, kind, sha256(canonical(payload)), JSON.stringify(result), JSON.stringify(files));
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
    await this.recover();
    return result;
  }

  ingestDocument(input: c.IngestDocumentInput): Promise<c.IngestDocumentResult> {
    return this.invoke(input, c.ingestDocumentInputSchema, c.ingestDocumentResultSchema, 'write', async value => {
      const company = value.subject.id, principal = value.auth.principal_id;
      if (/[\\/]/.test(value.file.filename)) throw failure('INVALID_INPUT', 'INVALID_INPUT', 'Filename must be a base name');
      try { await resolveDataPath(this.root, value.file.filename); } catch { throw failure('INVALID_INPUT', 'INVALID_INPUT', 'Unsafe filename'); }
      if (sha256(value.file.content) !== value.file.sha256) throw failure('INVALID_INPUT', 'INVALID_INPUT', 'File SHA256 mismatch');
      const payload = { subject: value.subject, actor: { principal_id: principal, actor_type: value.auth.actor_type }, file: { filename: value.file.filename, sha256: value.file.sha256 }, metadata: value.metadata };
      const previous = this.replay(company, principal, value.operation_id, 'document', payload);
      if (previous) return { ...z.object({}).passthrough().parse(previous), request_id: value.request_id };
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
      return this.commit(company, principal, value.operation_id, 'document', payload, receipt, files, () => {
        this.db.prepare('INSERT INTO documents(document_id,company_id,filename,document_type,published_at,report_period,original_path,parsed_path,file_sha256,parse_status,parse_error,parser_version,uploaded_at,parsed_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
          .run(documentId, company, value.file.filename, value.metadata.document_type, value.metadata.published_at, value.metadata.report_period, original, parsed, value.file.sha256, status, parseError, extension ? 'utf8-codepoints-1600-v1' : null, now, text === null ? null : now);
        chunks.forEach((chunk, index) => this.db.prepare('INSERT INTO document_chunks(chunk_id,document_id,chunk_index,content) VALUES(?,?,?,?)').run(chunk.id, documentId, index, chunk.content));
      });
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

  appendContext(input: c.AppendContextInput): Promise<c.AppendContextResult> {
    return this.invoke(input, c.appendContextInputSchema, c.appendContextResultSchema, 'write', async value => {
      const company = value.subject.id, principal = value.auth.principal_id;
      const payload = { subject: value.subject, actor: { principal_id: principal, actor_type: value.auth.actor_type }, session_id: value.session_id, context_id: value.context_id, source_type: value.source_type, messages: value.messages };
      const previous = this.replay(company, principal, value.operation_id, 'context', payload);
      if (previous) return { ...z.object({}).passthrough().parse(previous), request_id: value.request_id };
      if (new Set(value.messages.map(message => message.message_id)).size !== value.messages.length) throw failure('INVALID_INPUT', 'INVALID_INPUT', 'Duplicate message IDs');
      const now = new Date().toISOString(), contextId = value.context_id ?? id('ctx');
      const row = this.db.prepare('SELECT * FROM contexts WHERE context_id=?').get(contextId);
      let stored: ContextFile = { context_id: contextId, company_id: company, session_id: value.session_id, source_type: value.source_type, messages: [] };
      if (row) {
        if (row.company_id !== company) throw failure('FORBIDDEN', 'FORBIDDEN', 'Context belongs to another company');
        stored = await this.readContext(z.object({ file_path: z.string(), content_hash: c.hashSchema }).parse(row));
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
      const doc = z.object({ original_path: z.string(), parsed_path: z.string().nullable(), file_sha256: c.hashSchema, uploaded_at: c.utcSchema, parsed_at: c.utcSchema.nullable(), parse_status: z.string() }).parse(raw);
      if (asOf && (doc.uploaded_at > asOf || (doc.parsed_at && doc.parsed_at > asOf))) return unavailable();
      const chunk = this.db.prepare('SELECT * FROM document_chunks WHERE document_id=? AND chunk_id=?').get(ref.document_id, ref.chunk_id);
      if (!chunk) return missing('Chunk not registered under document');
      await readVerified(this.root, doc.original_path, doc.file_sha256);
      if (doc.parse_status !== 'completed' || !doc.parsed_path || !doc.parsed_at) throw new Error('Chunk belongs to unparsed document');
      const all = this.db.prepare('SELECT content FROM document_chunks WHERE document_id=? ORDER BY chunk_index').all(ref.document_id);
      await readVerified(this.root, doc.parsed_path, sha256(all.map(row => z.string().parse(row.content)).join('')));
      return { status: 'FOUND', evidence: c.sourceEvidenceSchema.parse({ ref, company_id: company, available_at: doc.parsed_at, text: chunk.content, relative_path: doc.parsed_path, page: chunk.page_start ?? null, section: chunk.section ?? null }) };
    }
    const row = this.db.prepare('SELECT * FROM contexts WHERE context_id=?').get(ref.context_id);
    if (!row) return missing('Context not registered');
    if (row.company_id !== company) throw failure('FORBIDDEN', 'FORBIDDEN', 'Source outside selected company');
    if (asOf && c.utcSchema.parse(row.created_at) > asOf) return unavailable();
    const context = await this.readContext(z.object({ file_path: z.string(), content_hash: c.hashSchema }).parse(row));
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
}
