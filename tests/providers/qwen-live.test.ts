import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DashScopeEmbeddingProvider } from '../../src/providers/dashscope-embedding.js';
import { QwenHttpEmbeddingProvider } from '../../src/providers/qwen-http.js';
import { openStorageDatabase } from '../../src/storage/database.js';
import { SourceStorage } from '../../src/storage/source-store.js';
import { decodeEmbedding } from '../../src/storage/embeddings.js';
import { temporaryDirectory } from '../storage/temp-dir.js';

const endpoint = process.env.QWEN_EMBEDDING_ENDPOINT;
const revision = process.env.QWEN_EMBEDDING_REVISION;
const dimensions = process.env.QWEN_EMBEDDING_DIMENSIONS;
const runtime = process.env.QWEN_EMBEDDING_RUNTIME;
const model = process.env.QWEN_EMBEDDING_MODEL;
const dashscope = model === 'text-embedding-v4';
const apiKey = process.env.QWEN_EMBEDDING_API_KEY;
const explicitLiveOptIn = process.env.RUN_LIVE_LLM_TEST === '1';
if (explicitLiveOptIn && model !== undefined && !dashscope) throw new Error('Unsupported QWEN_EMBEDDING_MODEL for the live smoke test');
const configured = Boolean(explicitLiveOptIn && endpoint && revision && dimensions && runtime && (!dashscope || apiKey));
if (!configured) console.info('[qwen-live] skipped: set RUN_LIVE_LLM_TEST=1 and configure endpoint, revision, dimensions and runtime; DashScope also requires QWEN_EMBEDDING_MODEL=text-embedding-v4 and QWEN_EMBEDDING_API_KEY');

describe('explicit live Qwen embedding smoke test', () => {
  it.skipIf(!configured)('persists a real model response bound to the published Memory', async () => {
    const provider = dashscope
      ? new DashScopeEmbeddingProvider({ endpoint: endpoint!, model: 'text-embedding-v4', revision: revision!, runtime: runtime!, dimensions: Number(dimensions), apiKey: apiKey! })
      : new QwenHttpEmbeddingProvider({ endpoint: endpoint!, revision: revision!, runtime: runtime!, dimensions: Number(dimensions), ...(apiKey ? { apiKey } : {}) });
    const root = await temporaryDirectory('qwen-live-storage-');
    const db = openStorageDatabase(join(root, 'memory.db'));
    const store = await SourceStorage.open(root, db, { embeddingProvider: provider });
    try {
      db.prepare('INSERT INTO companies VALUES(?,?,?,?,?)').run('cmp_live', 'Synthetic Live Example', '[]', '2026', '2026');
      const auth = { principal_id: 'live_smoke', actor_type: 'system' as const, authorized_company_ids: ['cmp_live'], capabilities: ['read' as const, 'write' as const] };
      const header = { request_id: 'req_live', subject: { type: 'company' as const, id: 'cmp_live' }, auth };
      const context = await store.appendContext({ ...header, operation_id: 'op_live_context', session_id: 'session_live', source_type: 'research_record', messages: [{ message_id: 'msg_live', role: 'user', body: 'Synthetic non-sensitive robotics embedding sample.', occurred_at: '2026-01-01T00:00:00.000Z', source_refs: [] }] });
      if (context.status !== 'OK') throw new Error('Live smoke source setup failed');
      const ref = { type: 'context_message' as const, context_id: context.data.context_id, message_id: 'msg_live' };
      const result = await store.commitMemory({ ...header, operation_id: 'op_live_memory', retrieval_status: 'NO_MATCH', proposal: { action: 'ADD', subtype: 'new', target_memory_id: null, expected_version: null, change_reason: 'explicit non-sensitive live provider smoke test', evidence_refs: [ref], proposed_memory: { memory_category: 'company_profile', memory_type: 'company_fact', topic_key: 'main_business', title: 'Synthetic live sample', body: 'Synthetic robotics business for provider validation only.[S1]', source_refs: [ref], related_memory_ids: [] } } });
      expect(result).toMatchObject({ status: 'OK', data: { outcome: 'committed', recovery: 'none', version: 1 } });
      const row = db.prepare('SELECT * FROM memory_embeddings').get();
      expect(row).toMatchObject({ company_id: 'cmp_live', memory_version: 1, embedding_model: provider.descriptor.model, model_revision: revision, embedding_dim: Number(dimensions) });
      const vector = decodeEmbedding(row!.embedding_vector as Uint8Array, Number(dimensions));
      expect(vector).toHaveLength(Number(dimensions));
      expect(Math.hypot(...vector)).toBeCloseTo(1, 5);
      expect(db.prepare('SELECT count(*) AS n FROM memory_fts').get()?.n).toBe(1);
    } finally { store.close(); }
  }, 120_000);
});
