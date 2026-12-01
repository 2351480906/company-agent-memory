import { createHash } from 'node:crypto';
import { unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { riskStatusSchema, trackingStatusSchema } from '../../src/domain/taxonomy.js';
import { DefaultCompanyProfile } from '../../src/profile/index.js';
import type { ChatCompletionProvider } from '../../src/providers/llm-chat.js';
import { RetrievalService } from '../../src/retrieval/service.js';
import { openStorageDatabase } from '../../src/storage/database.js';
import { SourceStorage } from '../../src/storage/source-store.js';
import { temporaryDirectory } from '../storage/temp-dir.js';

const stores: SourceStorage[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

const authA = {
  principal_id: 'analyst_a',
  actor_type: 'system' as const,
  authorized_company_ids: ['cmp_001'],
  capabilities: ['read' as const, 'write' as const],
};

const authB = {
  principal_id: 'analyst_b',
  actor_type: 'system' as const,
  authorized_company_ids: ['cmp_002'],
  capabilities: ['read' as const, 'write' as const],
};

const supported = (text: string, citationKeys: string[] = ['MREF_1']) => ({ text, citation_keys: citationKeys });

async function setupRealWorld() {
  const root = await temporaryDirectory('profile-storage-int-');
  const db = openStorageDatabase(join(root, 'memory.db'));
  db.exec(
    "INSERT INTO companies VALUES('cmp_001','星辰精密科技（synthetic）','[\"星辰精密\"]','2026','2026');" +
      "INSERT INTO companies VALUES('cmp_002','华明新材（synthetic）','[\"华明新材\"]','2026','2026');",
  );
  const store = await SourceStorage.open(root, db, {
    approveStates: ({ proposal, previous }) => {
      const s = 'status_suggestions' in proposal ? proposal.status_suggestions : undefined;
      return {
        ...(s?.verification_status ? { verification_status: s.verification_status } : {}),
        ...(s?.tracking_status ? { tracking_status: trackingStatusSchema.parse(s.tracking_status) } : {}),
        ...(s?.status_as_of ? { status_as_of: s.status_as_of } : {}),
        ...(s?.risk_status ? { risk_status: riskStatusSchema.parse(s.risk_status) } : {}),
        ...(proposal.action !== 'SKIP' &&
        proposal.action !== 'INVALIDATE' &&
        proposal.proposed_memory.memory_type === 'risk' &&
        previous?.metadata.memory_type !== 'risk'
          ? { independent_risk_approved: true }
          : {}),
      };
    },
  });
  stores.push(store);
  const retrieval = new RetrievalService(store);
  return { root, db, store, retrieval };
}

describe('CompanyProfile + real SourceStorage + real RetrievalService integration (T17–T21)', () => {
  it('fails closed without invoking the model when an authoritative source file is corrupted', async () => {
    const { root, db, store, retrieval } = await setupRealWorld();
    const bytes = Buffer.from('【synthetic】公司主营精密制造。', 'utf8');
    const ingested = await store.ingestDocument({
      request_id: 'req_fault_doc', operation_id: 'op_fault_doc', subject: { type: 'company', id: 'cmp_001' }, auth: authA,
      file: { filename: 'fault-source.md', content: bytes, sha256: createHash('sha256').update(bytes).digest('hex') },
      metadata: { document_type: 'research_report', published_at: '2026-01-01T00:00:00.000Z', report_period: null },
    });
    if (ingested.status !== 'OK') throw new Error('Expected source ingest');
    const sourceRef = { type: 'document_chunk' as const, document_id: ingested.data.document_id, chunk_id: ingested.data.chunk_ids[0]! };
    const committed = await store.commitMemory({
      request_id: 'req_fault_memory', operation_id: 'op_fault_memory', subject: { type: 'company', id: 'cmp_001' }, auth: authA,
      retrieval_status: 'NO_MATCH',
      proposal: {
        action: 'ADD', subtype: 'new', target_memory_id: null, expected_version: null, change_reason: '受控来源故障回归', evidence_refs: [sourceRef],
        proposed_memory: {
          memory_category: 'company_profile', memory_type: 'company_fact', topic_key: 'main_business', title: '主营业务',
          body: '公司主营精密制造[S1]。', source_refs: [sourceRef], related_memory_ids: [],
        },
      },
    });
    if (committed.status !== 'OK' && committed.status !== 'PARTIAL') throw new Error('Expected Memory publication');
    const parsedPath = db.prepare('SELECT parsed_path FROM documents WHERE document_id=?').get(ingested.data.document_id)?.parsed_path;
    if (typeof parsedPath !== 'string') throw new Error('Expected parsed path');
    await unlink(join(root, parsedPath));

    let modelCalls = 0;
    const service = new DefaultCompanyProfile({
      retrieval,
      chatProvider: { model: 'must-not-run', async complete() { modelCalls += 1; return '{}'; } },
    });
    const beforeMemories = db.prepare('SELECT count(*) AS n FROM memories').get()?.n;
    const beforeEvents = db.prepare('SELECT count(*) AS n FROM memory_events').get()?.n;
    const response = await service.generateCompanySynthesis({
      request_id: 'req_fault_synthesis', subject: { type: 'company', id: 'cmp_001' }, auth: authA, query_text: '概括主营业务', as_of: null,
    });
    expect(response.status).toBe('ERROR');
    expect(modelCalls).toBe(0);
    expect(db.prepare('SELECT count(*) AS n FROM memories').get()?.n).toBe(beforeMemories);
    expect(db.prepare('SELECT count(*) AS n FROM memory_events').get()?.n).toBe(beforeEvents);
  });

  it('generates deterministic profile.md and Category-6 synthesis with strict zero-write invariant (T17, T18, T20, T21)', async () => {
    const { db, store, retrieval } = await setupRealWorld();

    const docBytes = Buffer.from(
      '【synthetic 测试材料】2024年度星辰精密实现营收18.60亿元，同比增长22.37%；因涉嫌贸易披露问题被立案调查。',
      'utf8',
    );
    const ingested = await store.ingestDocument({
      request_id: 'req_doc',
      operation_id: 'op_doc',
      subject: { type: 'company', id: 'cmp_001' },
      auth: authA,
      file: {
        filename: 'synthetic-report.md',
        content: docBytes,
        sha256: createHash('sha256').update(docBytes).digest('hex'),
      },
      metadata: {
        document_type: 'annual_report',
        published_at: '2025-03-20T00:00:00.000Z',
        report_period: '2024',
      },
    });
    if (ingested.status !== 'OK') throw new Error('Expected OK ingest');
    const docRef = {
      type: 'document_chunk' as const,
      document_id: ingested.data.document_id,
      chunk_id: ingested.data.chunk_ids[0]!,
    };

    // 写入 1 条财务特征 + 1 条独立风险记忆 + 1 条随后失效的记忆
    const addFin = await store.commitMemory({
      request_id: 'req_add_fin',
      operation_id: 'op_add_fin',
      subject: { type: 'company', id: 'cmp_001' },
      auth: authA,
      retrieval_status: 'NO_MATCH',
      proposal: {
        action: 'ADD',
        subtype: 'new',
        target_memory_id: null,
        expected_version: null,
        change_reason: '新增2024营收表现',
        evidence_refs: [docRef],
        proposed_memory: {
          memory_category: 'financial_characteristics',
          memory_type: 'company_fact',
          topic_key: 'revenue_performance',
          title: '营业收入规模与增长',
          body: '2024年度实现营业收入18.60亿元，同比增长22.37%[S1]。',
          source_refs: [docRef],
          report_periods: ['2024'],
          related_memory_ids: [],
        },
      },
    });
    if (addFin.status !== 'OK' && addFin.status !== 'PARTIAL') throw new Error('addFin failed');
    if (addFin.data.outcome === 'skipped') throw new Error('unexpected skip');
    const finId = addFin.data.memory_id;

    const addRisk = await store.commitMemory({
      request_id: 'req_add_risk',
      operation_id: 'op_add_risk',
      subject: { type: 'company', id: 'cmp_001' },
      auth: authA,
      retrieval_status: 'NO_MATCH',
      proposal: {
        action: 'ADD',
        subtype: 'new',
        target_memory_id: null,
        expected_version: null,
        change_reason: '新增立案调查独立风险',
        evidence_refs: [docRef],
        proposed_memory: {
          memory_category: 'tracking_issue',
          memory_type: 'risk',
          topic_key: 'regulatory_attention',
          title: '涉嫌披露问题立案调查风险',
          body: '因涉嫌贸易披露问题被立案调查，目前仍在核查中[S1]。',
          source_refs: [docRef],
          related_memory_ids: [],
        },
        status_suggestions: {
          origin: 'update',
          tracking_status: 'in_progress',
          status_as_of: '2025-03-20',
          risk_status: 'under_review',
          reason: '立案调查进行中',
          evidence_refs: [docRef],
        },
      },
    });
    if (addRisk.status !== 'OK' && addRisk.status !== 'PARTIAL') throw new Error('addRisk failed');
    if (addRisk.data.outcome === 'skipped') throw new Error('unexpected skip');
    const riskId = addRisk.data.memory_id;

    const addOld = await store.commitMemory({
      request_id: 'req_add_old',
      operation_id: 'op_add_old',
      subject: { type: 'company', id: 'cmp_001' },
      auth: authA,
      retrieval_status: 'NO_MATCH',
      proposal: {
        action: 'ADD',
        subtype: 'new',
        target_memory_id: null,
        expected_version: null,
        change_reason: '新增错误事件',
        evidence_refs: [docRef],
        proposed_memory: {
          memory_category: 'major_event',
          memory_type: 'event',
          topic_key: 'other_material_event',
          title: '误归属的无效事件',
          body: '该事件随后被确认误归属[S1]。',
          source_refs: [docRef],
          related_memory_ids: [],
        },
      },
    });
    if (addOld.status !== 'OK' && addOld.status !== 'PARTIAL') throw new Error('addOld failed');
    if (addOld.data.outcome === 'skipped') throw new Error('unexpected skip');
    await store.commitMemory({
      request_id: 'req_inv_old',
      operation_id: 'op_inv_old',
      subject: { type: 'company', id: 'cmp_001' },
      auth: authA,
      retrieval_status: 'OK',
      proposal: {
        action: 'INVALIDATE',
        subtype: 'invalid',
        target_memory_id: addOld.data.memory_id,
        expected_version: 1,
        change_reason: '确认误归属，标记失效',
        evidence_refs: [docRef],
      },
    });

    const chatProvider: ChatCompletionProvider = {
      model: 'controlled-synthesis-test',
      async complete(request) {
        const prompt = request.messages[1]?.content ?? '';
        const citationKeyFor = (memoryId: string) => {
          const match = new RegExp(`citation_key: (MREF_[1-9][0-9]*), memory_id: ${memoryId},`).exec(prompt);
          if (!match?.[1]) throw new Error(`Missing trusted citation key for ${memoryId}`);
          return match[1];
        };
        const finKey = citationKeyFor(finId);
        const riskKey = citationKeyFor(riskId);
        return JSON.stringify({
          as_of_info: supported('截至2024年报及2025-03-20立案信息', [finKey, riskKey]),
          overall_stance: supported(
            '【已有事实】2024年营收18.60亿元（+22.37%），但公司存在尚在核查中的立案调查风险。【综合归纳】收入增长较快但合规风险待核验。',
            [finKey, riskKey],
          ),
          cross_dimension_clues: [
            supported(`财务增长（${finId}@v1）与贸易披露立案调查风险（${riskId}@v1）并存，需关注收入增长质量。`, [finKey, riskKey]),
          ],
          highlights_and_risks: {
            highlights: [supported(`2024年营收同比增长22.37%（${finId}@v1）。`, [finKey])],
            risks_and_concerns: [supported(`【核查中】立案调查处于 under_review 状态（${riskId}@v1）。`, [riskKey])],
          },
          information_gaps: [supported('尚缺毛利率、现金流及立案最终调查结论。', [finKey, riskKey])],
          follow_up_focus: [supported('持续跟踪监管立案调查进展。', [riskKey])],
          cited_memory_refs: [
            {
              memory_id: finId,
              version: 1,
              memory_category: 'financial_characteristics',
              topic_key: 'revenue_performance',
            },
            {
              memory_id: riskId,
              version: 1,
              memory_category: 'tracking_issue',
              topic_key: 'regulatory_attention',
            },
          ],
        });
      },
    };

    const profileService = new DefaultCompanyProfile({
      retrieval,
      chatProvider,
      companyNames: { cmp_001: '星辰精密科技（synthetic）' },
    });

    // 1. 验证确定性 profile.md：不包含 invalidated 记忆
    const profileRes = await profileService.getCompanyProfile({
      request_id: 'req_profile',
      subject: { type: 'company', id: 'cmp_001' },
      auth: authA,
      as_of: null,
    });
    expect(profileRes.status).toBe('OK');
    if (profileRes.status === 'OK') {
      expect(profileRes.data.stale).toBe(false);
      expect(profileRes.data.source_memories).toEqual([
        { memory_id: finId, version: 1 },
        { memory_id: riskId, version: 1 },
      ]);
      expect(profileRes.data.body).toContain('营业收入规模与增长');
      expect(profileRes.data.body).toContain('风险状态：under_review');
      expect(profileRes.data.body).not.toContain('误归属的无效事件');
    }

    // 2. T17 & T18：记录调用前数据库状态，验证生成第六类综合观察后零写入且风险状态不变
    const beforeMemories = db.prepare('SELECT count(*) AS n FROM memories').get()?.n;
    const beforeEvents = db.prepare('SELECT count(*) AS n FROM memory_events').get()?.n;
    const beforeRisk = db
      .prepare('SELECT version, risk_status, tracking_status FROM memories WHERE memory_id=?')
      .get(riskId);

    const synthRes = await profileService.generateCompanySynthesis({
      request_id: 'req_synth_t17',
      subject: { type: 'company', id: 'cmp_001' },
      auth: authA,
      query_text: '请综合梳理公司整体经营趋势和主要风险特征',
      as_of: null,
    });

    expect(synthRes.status).toBe('OK');
    if (synthRes.status === 'OK') {
      expect(synthRes.data.company_id).toBe('cmp_001');
      expect(synthRes.data.source_memories).toEqual([
        { memory_id: finId, version: 1 },
        { memory_id: riskId, version: 1 },
      ]);
      expect(synthRes.data.body).toContain('非独立权威事实来源');
      expect(synthRes.data.body).toContain(`${finId}@v1`);
      expect(synthRes.data.body).toContain(`${riskId}@v1`);
    }

    // T18 硬断言：零正式记忆新增、零事件新增、原风险状态与版本完全不变
    expect(db.prepare('SELECT count(*) AS n FROM memories').get()?.n).toBe(beforeMemories);
    expect(db.prepare('SELECT count(*) AS n FROM memory_events').get()?.n).toBe(beforeEvents);
    expect(
      db
        .prepare('SELECT version, risk_status, tracking_status FROM memories WHERE memory_id=?')
        .get(riskId),
    ).toEqual(beforeRisk);

    // T20：跨公司隔离返回 FORBIDDEN
    const crossRes = await profileService.generateCompanySynthesis({
      request_id: 'req_t20',
      subject: { type: 'company', id: 'cmp_001' },
      auth: authB,
      query_text: '查看对手企业综合观察',
      as_of: null,
    });
    expect(crossRes.status).toBe('FORBIDDEN');

    // T21：User 主体返回 UNSUPPORTED_SUBJECT
    const userRes = await profileService.generateCompanySynthesis({
      request_id: 'req_t21',
      subject: { type: 'user', id: 'usr_01' },
      auth: authA,
      query_text: '我的个人综合观察',
      as_of: null,
    });
    expect(userRes.status).toBe('UNSUPPORTED_SUBJECT');
  });

  it('respects historical as_of cutoff without leaking future versions or later memories (T19)', async () => {
    const { store, retrieval } = await setupRealWorld();
    const docBytes = Buffer.from('【synthetic】星辰精密历史时间点测试资料。', 'utf8');
    const ingested = await store.ingestDocument({
      request_id: 'req_doc_h',
      operation_id: 'op_doc_h',
      subject: { type: 'company', id: 'cmp_001' },
      auth: authA,
      file: {
        filename: 'hist-synthetic.md',
        content: docBytes,
        sha256: createHash('sha256').update(docBytes).digest('hex'),
      },
      metadata: { document_type: 'annual_report', published_at: null, report_period: '2024' },
    });
    if (ingested.status !== 'OK') throw new Error('ingest failed');
    const docRef = {
      type: 'document_chunk' as const,
      document_id: ingested.data.document_id,
      chunk_id: ingested.data.chunk_ids[0]!,
    };

    const addV1 = await store.commitMemory({
      request_id: 'req_v1',
      operation_id: 'op_v1',
      subject: { type: 'company', id: 'cmp_001' },
      auth: authA,
      retrieval_status: 'NO_MATCH',
      proposal: {
        action: 'ADD',
        subtype: 'new',
        target_memory_id: null,
        expected_version: null,
        change_reason: 'V1 基础画像',
        evidence_refs: [docRef],
        proposed_memory: {
          memory_category: 'company_profile',
          memory_type: 'company_fact',
          topic_key: 'main_business',
          title: '主营业务',
          body: 'V1内容：主营传统铝合金压铸件[S1]。',
          source_refs: [docRef],
          related_memory_ids: [],
        },
      },
    });
    if (addV1.status !== 'OK' && addV1.status !== 'PARTIAL') throw new Error('v1 failed');
    if (addV1.data.outcome === 'skipped') throw new Error('unexpected skip');
    const memId = addV1.data.memory_id;

    const v1Snapshot = await store.getMemory({
      request_id: 'req_get_v1',
      subject: { type: 'company', id: 'cmp_001' },
      auth: authA,
      memory_id: memId,
      version: 1,
    });
    if (v1Snapshot.status !== 'OK') throw new Error('get v1 failed');
    const cutoffAfterV1 = v1Snapshot.data.snapshot.changed_at;

    // 稍后发布 V2（模拟未来演进）
    await new Promise((resolve) => setTimeout(resolve, 15));
    await store.commitMemory({
      request_id: 'req_v2',
      operation_id: 'op_v2',
      subject: { type: 'company', id: 'cmp_001' },
      auth: authA,
      retrieval_status: 'OK',
      proposal: {
        action: 'UPDATE',
        subtype: 'evolve',
        target_memory_id: memId,
        expected_version: 1,
        change_reason: 'V2 未来演进',
        evidence_refs: [docRef],
        proposed_memory: {
          memory_category: 'company_profile',
          memory_type: 'company_fact',
          topic_key: 'main_business',
          title: '主营业务',
          body: 'V2未来内容：已全面转型人形机器人执行器[S1]。',
          source_refs: [docRef],
          related_memory_ids: [],
        },
      },
    });

    const capturedPrompts: string[] = [];
    const histChat: ChatCompletionProvider = {
      model: 'controlled-hist-synthesis',
      async complete(req) {
        capturedPrompts.push(req.messages[1]?.content ?? '');
        return JSON.stringify({
          as_of_info: supported('截至V1历史时间点'),
          overall_stance: supported('【已有事实】截至该时点，公司主营传统铝合金压铸件。'),
          cross_dimension_clues: [],
          highlights_and_risks: { highlights: [supported('传统压铸主业稳定')], risks_and_concerns: [] },
          information_gaps: [supported('尚缺该时点后的业务演进信息')],
          follow_up_focus: [supported('关注后续产品线拓展')],
          cited_memory_refs: [
            {
              memory_id: memId,
              version: 1,
              memory_category: 'company_profile',
              topic_key: 'main_business',
            },
          ],
        });
      },
    };

    const profileService = new DefaultCompanyProfile({
      retrieval,
      chatProvider: histChat,
      companyNames: { cmp_001: '星辰精密科技（synthetic）' },
    });
    const histProfile = await profileService.getCompanyProfile({
      request_id: 'req_hist_profile',
      subject: { type: 'company', id: 'cmp_001' },
      auth: authA,
      as_of: cutoffAfterV1,
    });
    expect(histProfile.status).toBe('OK');
    if (histProfile.status === 'OK') {
      expect(histProfile.data.as_of).toBe(cutoffAfterV1);
      expect(histProfile.data.source_memories).toEqual([{ memory_id: memId, version: 1 }]);
      expect(histProfile.data.body).toContain('V1内容');
      expect(histProfile.data.body).not.toContain('人形机器人执行器');
    }

    // T19 综合观察路径：历史 as_of 严禁向 LLM Prompt、source_memories 或正文泄漏未来 V2
    const histSynth = await profileService.generateCompanySynthesis({
      request_id: 'req_hist_synth',
      subject: { type: 'company', id: 'cmp_001' },
      auth: authA,
      query_text: '请总结该历史时间点前的企业主营业务态势',
      as_of: cutoffAfterV1,
    });
    expect(capturedPrompts).toHaveLength(1);
    expect(capturedPrompts[0]).toContain('V1内容');
    expect(capturedPrompts[0]).not.toContain('人形机器人执行器');
    expect(capturedPrompts[0]).not.toContain(`${memId}@v2`);
    expect(histSynth.status).toBe('OK');
    if (histSynth.status === 'OK') {
      expect(histSynth.data.as_of).toBe(cutoffAfterV1);
      expect(histSynth.data.source_memories).toEqual([{ memory_id: memId, version: 1 }]);
      expect(histSynth.data.body).toContain('传统铝合金压铸件');
      expect(histSynth.data.body).not.toContain('人形机器人执行器');
      expect(histSynth.data.body).not.toContain(`${memId}@v2`);
    }
  });
});
