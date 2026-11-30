import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DefaultCompanyProfile } from '../../src/profile/index.js';
import { createOpenAICompatibleChatProviderFromEnv } from '../../src/providers/llm-chat.js';
import { RetrievalService } from '../../src/retrieval/service.js';
import { openStorageDatabase } from '../../src/storage/database.js';
import { SourceStorage } from '../../src/storage/source-store.js';
import { temporaryDirectory } from '../storage/temp-dir.js';

const explicitLiveOptIn = process.env.RUN_LIVE_LLM_TEST === '1';
const liveProvider = explicitLiveOptIn
  ? createOpenAICompatibleChatProviderFromEnv(process.env, { loadDotEnv: true })
  : null;
const configured = liveProvider !== null;
if (!configured) {
  console.info(
    '[synthesis-live] skipped: set RUN_LIVE_LLM_TEST=1 (with DEEPSEEK_API_KEY in local .env or shell env) to run the explicit real LLM Category-6 synthesis smoke test',
  );
}

describe('explicit live LLM Category-6 synthesis smoke test', () => {
  it.skipIf(!configured)(
    'generates schema-valid Category-6 synthesis from real SourceStorage and RetrievalService with zero formal writes',
    async () => {
      const root = await temporaryDirectory('synthesis-live-');
      const db = openStorageDatabase(join(root, 'memory.db'));
      db.prepare('INSERT INTO companies VALUES(?,?,?,?,?)').run(
        'cmp_live_syn',
        '星辰精密科技（synthetic）',
        '[]',
        '2026',
        '2026',
      );
      const store = await SourceStorage.open(root, db);
      try {
        const auth = {
          principal_id: 'live_syn_smoke',
          actor_type: 'system' as const,
          authorized_company_ids: ['cmp_live_syn'],
          capabilities: ['read' as const, 'write' as const],
        };
        const bytes = Buffer.from(
          '【synthetic 虚构企业资料】星辰精密科技主营新能源汽车压铸件；2024年营收18.60亿元（+22.37%），第一大客户占比34.20%。',
          'utf8',
        );
        const ingested = await store.ingestDocument({
          request_id: 'req_syn_doc',
          operation_id: 'op_syn_doc',
          subject: { type: 'company', id: 'cmp_live_syn' },
          auth,
          file: {
            filename: 'synthetic-annual.md',
            content: bytes,
            sha256: createHash('sha256').update(bytes).digest('hex'),
          },
          metadata: {
            document_type: 'annual_report',
            published_at: '2025-03-20T00:00:00.000Z',
            report_period: '2024',
          },
        });
        if (ingested.status !== 'OK') throw new Error('ingest failed');
        const docRef = {
          type: 'document_chunk' as const,
          document_id: ingested.data.document_id,
          chunk_id: ingested.data.chunk_ids[0]!,
        };

        await store.commitMemory({
          request_id: 'req_syn_m1',
          operation_id: 'op_syn_m1',
          subject: { type: 'company', id: 'cmp_live_syn' },
          auth,
          retrieval_status: 'NO_MATCH',
          proposal: {
            action: 'ADD',
            subtype: 'new',
            target_memory_id: null,
            expected_version: null,
            change_reason: 'seed profile',
            evidence_refs: [docRef],
            proposed_memory: {
              memory_category: 'company_profile',
              memory_type: 'company_fact',
              topic_key: 'main_business',
              title: '主营业务',
              body: '公司主营新能源汽车精密铝合金压铸件[S1]。',
              source_refs: [docRef],
              related_memory_ids: [],
            },
          },
        });

        await store.commitMemory({
          request_id: 'req_syn_m2',
          operation_id: 'op_syn_m2',
          subject: { type: 'company', id: 'cmp_live_syn' },
          auth,
          retrieval_status: 'NO_MATCH',
          proposal: {
            action: 'ADD',
            subtype: 'new',
            target_memory_id: null,
            expected_version: null,
            change_reason: 'seed finance',
            evidence_refs: [docRef],
            proposed_memory: {
              memory_category: 'financial_characteristics',
              memory_type: 'company_fact',
              topic_key: 'revenue_performance',
              title: '营业收入规模与增长',
              body: '2024年实现营业收入18.60亿元，同比增长22.37%；第一大客户占比34.20%[S1]。',
              source_refs: [docRef],
              report_periods: ['2024'],
              related_memory_ids: [],
            },
          },
        });

        const beforeCount = db.prepare('SELECT count(*) AS n FROM memories').get()?.n;
        const service = new DefaultCompanyProfile({
          retrieval: new RetrievalService(store),
          chatProvider: liveProvider,
          companyNames: { cmp_live_syn: '星辰精密科技（synthetic）' },
          maxRetries: 1,
        });

        const res = await service.generateCompanySynthesis({
          request_id: 'req_syn_live',
          subject: { type: 'company', id: 'cmp_live_syn' },
          auth,
          query_text: '请综合梳理这家公司的整体经营态势、主要关注点和信息缺口',
          as_of: null,
        });

        expect(res.status).toBe('OK');
        if (res.status === 'OK') {
          console.info(
            `[synthesis-live] model=${liveProvider!.model}, cited=${res.data.source_memories.length}, gaps=${res.data.information_gaps.length}`,
          );
          expect(res.data.source_memories.length).toBeGreaterThanOrEqual(1);
        }
        expect(db.prepare('SELECT count(*) AS n FROM memories').get()?.n).toBe(beforeCount);
      } finally {
        store.close();
      }
    },
    120_000,
  );
});
