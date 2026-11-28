import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DefaultMemoryExtraction } from '../../src/extraction/index.js';
import { createOpenAICompatibleChatProviderFromEnv } from '../../src/providers/llm-chat.js';
import { openStorageDatabase } from '../../src/storage/database.js';
import { SourceStorage } from '../../src/storage/source-store.js';
import { temporaryDirectory } from '../storage/temp-dir.js';

const skipRequested = process.env.SKIP_LIVE_LLM_TEST === '1';
const liveProvider = skipRequested
  ? null
  : createOpenAICompatibleChatProviderFromEnv(process.env, { loadDotEnv: true });
const configured = liveProvider !== null;
if (!configured) {
  console.info(
    '[extraction-live] skipped: set DEEPSEEK_API_KEY in local .env or shell env to run the real LLM extraction smoke test (set SKIP_LIVE_LLM_TEST=1 to skip even when .env is configured)',
  );
}

describe('explicit live LLM extraction smoke test', () => {
  it.skipIf(!configured)(
    'extracts schema-valid synthetic candidates through real SourceStorage and live chat API',
    async () => {
      const root = await temporaryDirectory('extraction-live-');
      const db = openStorageDatabase(join(root, 'memory.db'));
      db.prepare('INSERT INTO companies VALUES(?,?,?,?,?)').run(
        'cmp_live_ext',
        '星辰精密科技（synthetic）',
        '[]',
        '2026',
        '2026',
      );
      const store = await SourceStorage.open(root, db);
      try {
        const auth = {
          principal_id: 'live_ext_smoke',
          actor_type: 'system' as const,
          authorized_company_ids: ['cmp_live_ext'],
          capabilities: ['read' as const, 'write' as const],
        };
        const text =
          '【synthetic 虚构企业资料】星辰精密科技主营汽车精密铝合金压铸件的研发、生产与销售，控股股东为星辰控股。' +
          '2024年度公司实现营业收入18.60亿元，较2023年度的15.20亿元同比增长22.37%。';
        const bytes = Buffer.from(text, 'utf8');
        const ingested = await store.ingestDocument({
          request_id: 'req_live_ingest',
          operation_id: 'op_live_ingest',
          subject: { type: 'company', id: 'cmp_live_ext' },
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
        if (ingested.status !== 'OK') throw new Error('Live smoke ingest failed');

        const extractor = new DefaultMemoryExtraction({
          storage: store,
          chatProvider: liveProvider,
          companyName: '星辰精密科技（synthetic）',
          maxRetries: 1,
        });

        const result = await extractor.extractCandidates({
          request_id: 'req_live_extract',
          subject: { type: 'company', id: 'cmp_live_ext' },
          auth,
          source_refs: [
            {
              type: 'document_chunk',
              document_id: ingested.data.document_id,
              chunk_id: ingested.data.chunk_ids[0]!,
            },
          ],
        });

        expect(result.status).toBe('OK');
        if (result.status === 'OK') {
          console.info(
            `[extraction-live] model=${liveProvider!.model}, extracted=${result.data.candidates.length}`,
          );
          for (const cand of result.data.candidates) {
            console.info(
              `  - [${cand.memory_category}/${cand.topic_key}] ${cand.title} (periods=${JSON.stringify(cand.report_periods ?? [])})`,
            );
          }
          expect(result.data.candidates.length).toBeGreaterThanOrEqual(2);
          expect(result.data.candidates.every((c) => c.company_id === 'cmp_live_ext')).toBe(true);
        }
      } finally {
        store.close();
      }
    },
    120_000,
  );
});
