import { beforeEach, describe, expect, it, vi } from 'vitest';
import { coreTopics, memories, searchDemo, sourceFor } from '../../web/src/demo-data.js';
import { demoMemoryClient, WorkbenchDomainError } from '../../web/src/services/demo-memory-client.js';
import { buildCompanySynthesisFromProfile } from '../../web/src/services/synthesis-builder.js';
import { isActiveRisk, V13_TOPICS } from '../../web/src/services/taxonomy.js';
import {
  formatMemoryBusinessTime,
  formatUtcDateLabel,
  isTimestampAtOrBefore,
  isValidReportPeriod,
  isValidUtcMillis,
  UTC_MILLIS_PATTERN,
  validateMemoryEditContent,
} from '../../web/src/services/validation.js';

beforeEach(() => {
  demoMemoryClient.resetDemoState();
});

describe('synthetic presentation data (backwards-compatible facade)', () => {
  it('matches natural-language example questions without matching unrelated topics', () => {
    expect(searchDemo('公司如何盈利？', '全部主题', false).map((memory) => memory.id)).toEqual(['MEM-002']);
    expect(searchDemo('核心产品有哪些？', '全部主题', false).map((memory) => memory.id)).toEqual(['MEM-006']);
  });
  it('retains explicit topic and verification constraints even when no results remain', () => {
    expect(searchDemo('公司如何盈利？', '股权与控制', false)).toEqual([]);
    expect(searchDemo('竞争优势', '全部主题', true)).toEqual([]);
    expect(searchDemo('未知信息', '全部主题', false)).toEqual([]);
  });
  it('resolves every historical and current evidence anchor to a synthetic source', () => {
    for (const memory of memories) {
      for (const version of memory.versions) {
        for (const anchor of version.sourceIds) expect(sourceFor(anchor)?.section.text).toContain('虚构材料');
      }
    }
    expect(coreTopics).toHaveLength(6);
  });
});

describe('V1.3 DemoMemoryClient contract alignment & pure Long-Term Memory boundaries', () => {
  it('provides 6 distinct synthetic BSE-style companies and all 41 frozen V1.3 topics', () => {
    expect(demoMemoryClient.listCompanies().map((c) => c.company_id)).toEqual([
      'COMP-XUYANG',
      'COMP-QINGHE',
      'COMP-XINGLAN',
      'COMP-HUACHEN',
      'COMP-MINGYUAN',
      'COMP-ZERUI',
    ]);
    expect(V13_TOPICS).toHaveLength(41);
  });

  it('conforms all synthetic snapshots to V1.3 temporal formats, category/type pairs, and [Sn] rules (M-06, N-02, N-05)', () => {
    for (const company of demoMemoryClient.listCompanies()) {
      for (const period of company.report_periods) {
        expect(isValidReportPeriod(period)).toBe(true);
      }
      for (const preset of company.as_of_presets) {
        if (preset.value !== null) {
          expect(UTC_MILLIS_PATTERN.test(preset.value)).toBe(true);
        }
      }

      const sources = demoMemoryClient.listSources(company.company_id, null);
      for (const doc of sources) {
        expect(isValidUtcMillis(doc.available_at)).toBe(true);
        if (doc.published_at !== null) {
          expect(isValidUtcMillis(doc.published_at)).toBe(true);
        }
      }

      const profile = demoMemoryClient.getCompanyProfile(company.company_id, null);
      for (const rec of profile.memories) {
        for (const snap of rec.versions) {
          expect(UTC_MILLIS_PATTERN.test(snap.changed_at)).toBe(true);
          expect(UTC_MILLIS_PATTERN.test(snap.created_at)).toBe(true);
          expect(UTC_MILLIS_PATTERN.test(snap.updated_at)).toBe(true);
          for (const period of snap.report_periods) {
            expect(isValidReportPeriod(period)).toBe(true);
          }

          // V1.3 category <-> memory_type alignment
          if (snap.memory_category === 'tracking_issue') {
            expect(['regulatory_issue', 'risk']).toContain(snap.memory_type);
          } else if (snap.memory_category === 'major_event') {
            expect(snap.memory_type).toBe('event');
          } else if (snap.memory_category === 'review_record') {
            expect(snap.memory_type).toBe('review_record');
          } else {
            expect(snap.memory_type).toBe('company_fact');
          }

          expect(validateMemoryEditContent(snap.body, snap.source_refs.length).ok).toBe(true);
          for (const match of snap.body.matchAll(/\[S(\d+)\]/g)) {
            const idx = Number(match[1]);
            expect(String(idx)).toBe(match[1]);
            const binding = snap.source_refs[idx - 1]!;
            expect(binding.marker).toBe(`[S${idx}]`);
            expect(
              demoMemoryClient.resolveAnchor(company.company_id, binding.anchor, null)?.segment.text,
            ).toContain('虚构材料');
          }
        }
      }
    }

    // N-05: Strict allow-list for isActiveRisk and category summary alignment
    expect(isActiveRisk('risk', null)).toBe(false);
    expect(isActiveRisk('risk', 'resolved')).toBe(false);
    expect(isActiveRisk('risk', 'not_substantiated')).toBe(false);
    expect(isActiveRisk('risk', 'identified')).toBe(true);
    expect(isActiveRisk('risk', 'under_review')).toBe(true);

    const qhProfile = demoMemoryClient.getCompanyProfile('COMP-QINGHE', null);
    expect(qhProfile.risk_count).toBe(0);
    const qhTrackSummary = qhProfile.categories_summary.find((c) => c.category === 'tracking_issue');
    expect(qhTrackSummary?.risk_count).toBe(0);

    // M-06: Millisecond timestamp comparison handles differing precision accurately
    expect(isTimestampAtOrBefore('2026-03-20T23:59:59.000Z', '2026-03-20T23:59:59Z')).toBe(true);
    expect(isTimestampAtOrBefore('2026-03-20T23:59:59.500Z', '2026-03-20T23:59:59.000Z')).toBe(false);

    // Minor-02: formatUtcDateLabel validates UTC millis and handles null gracefully
    expect(formatUtcDateLabel('2026-03-18T08:00:00.000Z')).toBe('2026-03-18');
    expect(formatUtcDateLabel(null)).toBe('发布时间未注明');
    expect(formatUtcDateLabel('2026-03-18')).toBe('发布时间未注明');

    // M-06: Business time formatter checks effective_from and never fabricates "长期有效"
    const mem1 = demoMemoryClient.getMemoryRecord('COMP-XUYANG', 'MEM-001', null)!.current;
    expect(formatMemoryBusinessTime(mem1)).toEqual({
      label: '生效时间区间',
      value: '2025-01-01 起生效',
    });
    expect(
      formatMemoryBusinessTime({ ...mem1, effective_from: null, effective_to: null, report_periods: [] }),
    ).toEqual({
      label: '生效时间区间',
      value: '时间未注明',
    });
  });

  it('detects multiple companies in a single turn and recalls memories across both', () => {
    const detected = demoMemoryClient.detectCompaniesFromText('对比旭阳新材和清禾精密材料的毛利率与风险');
    expect(detected).toEqual(['COMP-XUYANG', 'COMP-QINGHE']);

    const turn = demoMemoryClient.runAgentTurn({
      text: '对比旭阳新材和清禾精密材料的毛利率与风险',
      sessionCompanyIds: [],
      asOf: null,
    });
    expect(turn.detected_company_ids).toEqual(['COMP-XUYANG', 'COMP-QINGHE']);
    expect(turn.assistant_message.recalled_memories?.some((m) => m.company_id === 'COMP-XUYANG')).toBe(true);
    expect(turn.assistant_message.recalled_memories?.some((m) => m.company_id === 'COMP-QINGHE')).toBe(true);
  });

  it('returns explicit memory_gap instead of stateless RAG document fallback when topic has no memory', () => {
    const res = demoMemoryClient.searchMemories({
      company_id: 'COMP-XUYANG',
      query_text: '华东成品周转仓租赁情况？',
      as_of: null,
      category: 'all',
      topic_key: 'all',
      verified_only: false,
      verification_status: 'all',
      lifecycle_status: 'active',
      tracking_status: 'all',
      risk_status: 'all',
      report_period: 'all',
    });
    expect(res.status).toBe('NO_MATCH');
    expect(res.hits).toHaveLength(0);

    const turn = demoMemoryClient.runAgentTurn({
      text: '旭阳新材华东成品周转仓的租赁情况？',
      sessionCompanyIds: [],
      asOf: null,
    });
    expect(turn.assistant_message.answer_kind).toBe('memory_gap');
    expect(turn.assistant_message.text).toContain('信息缺口');
  });

  it('excludes invalidated memories from current profile and replays historical states via as_of', () => {
    const latest = demoMemoryClient.getCompanyProfile('COMP-XUYANG', null);
    expect(latest.memories.some((m) => m.memory_id === 'MEM-013')).toBe(false);
    expect(latest.invalidated_count).toBe(1);

    const beforeClarification = demoMemoryClient.getCompanyProfile('COMP-XUYANG', '2026-03-20T23:59:59.000Z');
    const mem13 = beforeClarification.memories.find((m) => m.memory_id === 'MEM-013');
    expect(mem13?.current.version).toBe(1);
    expect(mem13?.current.lifecycle_status).toBe('active');
    expect(mem13?.current.verification_status).toBe('unverified');

    const q3Replay = demoMemoryClient.getCompanyProfile('COMP-XUYANG', '2025-10-01T23:59:59.000Z');
    const mem1 = q3Replay.memories.find((m) => m.memory_id === 'MEM-001');
    expect(mem1?.current.version).toBe(1);
    expect(mem1?.current.body).not.toContain('新能源装备');
  });

  it('prevents ALL future info leaks in 6th-category synthesis across Xuyang, Qinghe, and Xinglan historical cutoffs (B-01)', () => {
    const synthLatest = demoMemoryClient.getCompanySynthesis('COMP-XUYANG', null);
    expect(synthLatest.is_derived_non_memory).toBe(true);
    expect(synthLatest.disclaimer).toContain('非正式长期记忆');
    expect(synthLatest.source_memories.length).toBeGreaterThan(0);
    expect(
      synthLatest.caution_memories.some((m) => m.memory_id === 'MEM-008' && m.verification_status === 'disputed'),
    ).toBe(true);

    // 1. Xuyang 2025-10-01: overall_stance, card_stance, AND followups must NOT leak 2025 annual report or 2026 events
    const xy2025 = demoMemoryClient.getCompanySynthesis('COMP-XUYANG', '2025-10-01T23:59:59.000Z');
    const xy2025AllText = [
      xy2025.overall_stance,
      xy2025.card_stance,
      ...xy2025.followup_directions,
    ].join('\n');
    expect(xy2025AllText).not.toContain('2025 年度报告');
    expect(xy2025AllText).not.toContain('穿透');
    expect(xy2025AllText).not.toContain('同一控制');
    expect(xy2025AllText).not.toContain('问询');
    expect(xy2025AllText).not.toContain('终验');
    expect(xy2025AllText).not.toContain('MEM-010');
    expect(xy2025.overall_stance).not.toContain('当前引用记忆均已核实');

    // 2. Xuyang 2026-03-20: shows rumor MEM-013@v1 and expansion delay MEM-009@v1, NO April inquiry/dispute
    const xyMar = demoMemoryClient.getCompanySynthesis('COMP-XUYANG', '2026-03-20T23:59:59.000Z');
    const xyMarAllText = [xyMar.overall_stance, xyMar.card_stance, ...xyMar.followup_directions].join('\n');
    expect(xyMarAllText).toContain('传闻');
    expect(xyMarAllText).toContain('MEM-013@v1');
    expect(xyMarAllText).not.toContain('问询');
    expect(xyMarAllText).not.toContain('终验');
    expect(xyMarAllText).not.toContain('同一汽车集团');

    // 3. Qinghe 2026-03-10 (before 2026-03-26 correction & 2026-04-06 VOC closure)
    const qhHist = demoMemoryClient.getCompanySynthesis('COMP-QINGHE', '2026-03-10T23:59:59.000Z');
    const qhHistAllText = [qhHist.overall_stance, qhHist.card_stance, ...qhHist.followup_directions].join('\n');
    expect(qhHistAllText).toContain('36.8%');
    expect(qhHistAllText).toContain('核查评估中');
    expect(qhHistAllText).not.toContain('34.1%');
    expect(qhHistAllText).not.toContain('更正');
    expect(qhHistAllText).not.toContain('已闭环');
    expect(qhHistAllText).not.toContain('暂未证实');
    expect(qhHist.followup_directions.some((f) => f.includes('QH-MEM-003@v1'))).toBe(true);

    // 4. Xinglan 2026-03-15 (before 2026-04-02 audit corroboration & 2026-04-08 1.15B order)
    const xlHist = demoMemoryClient.getCompanySynthesis('COMP-XINGLAN', '2026-03-15T23:59:59.000Z');
    const xlHistAllText = [xlHist.overall_stance, xlHist.card_stance, ...xlHist.followup_directions].join('\n');
    expect(xlHistAllText).not.toContain('1.15');
    expect(xlHistAllText).not.toContain('专项审计');
    expect(xlHist.followup_directions.some((f) => f.includes('XL-MEM-004@v1'))).toBe(true);
  });

  it('enforces as_of cutoff on both document-level and segment-level source resolution (M-05)', () => {
    const cutoff = '2026-03-20T23:59:59.000Z';
    // Available before cutoff: DOC-006 F01 (2026-01-15), CTX-001 R05 (2026-03-05)
    expect(demoMemoryClient.resolveAnchor('COMP-XUYANG', 'F01', cutoff)).toBeDefined();
    expect(demoMemoryClient.resolveAnchor('COMP-XUYANG', 'R05', cutoff)).toBeDefined();

    // Unavailable before cutoff: F03 (2026-04-02), R01 (2026-04-08), E01 (2026-03-28), E02 (2026-04-10)
    expect(demoMemoryClient.resolveAnchor('COMP-XUYANG', 'F03', cutoff)).toBeUndefined();
    expect(demoMemoryClient.resolveAnchor('COMP-XUYANG', 'R01', cutoff)).toBeUndefined();
    expect(demoMemoryClient.resolveAnchor('COMP-XUYANG', 'E01', cutoff)).toBeUndefined();

    // Document-level available_at cutoff: DOC-001 (2026-03-18) must not resolve at 2025-10-01
    expect(demoMemoryClient.resolveAnchor('COMP-XUYANG', 'A03', '2025-10-01T23:59:59.000Z')).toBeUndefined();

    // Search citations at historical cutoff must only return sources available <= as_of
    const res = demoMemoryClient.searchMemories({
      company_id: 'COMP-XUYANG',
      query_text: '主营业务',
      as_of: '2025-10-01T23:59:59.000Z',
      category: 'all',
      topic_key: 'all',
      verified_only: false,
      verification_status: 'all',
      lifecycle_status: 'active',
      tracking_status: 'all',
      risk_status: 'all',
      report_period: 'all',
    });
    expect(res.status).toBe('OK');
    expect(res.citations.map((c) => c.anchor)).toEqual(['D01']);
  });

  it('enforces expected_version, evidence-backed verification, non-corroborate subtype, and edit validation (M-04, N-02)', () => {
    // Reject invalid [S01], [S0], out-of-range [S9], and YAML frontmatter
    expect(validateMemoryEditContent('正文引用[S01]', 2).ok).toBe(false);
    expect(validateMemoryEditContent('正文引用[S0]', 2).ok).toBe(false);
    expect(validateMemoryEditContent('正文引用[S3]', 2).ok).toBe(false);
    expect(validateMemoryEditContent('---\ntitle: hack\n---\n正文[S1]', 2).ok).toBe(false);
    expect(validateMemoryEditContent('规范引用[S1]与[S2]', 2).ok).toBe(true);

    // Reject empty/short review_note on confirmMemoryVerification
    expect(() =>
      demoMemoryClient.confirmMemoryVerification({
        company_id: 'COMP-XUYANG',
        memory_id: 'MEM-004',
        expected_version: 1,
        review_note: '好',
      }),
    ).toThrow(WorkbenchDomainError);

    // Reject stale expected_version (VERSION_CONFLICT)
    try {
      demoMemoryClient.confirmMemoryVerification({
        company_id: 'COMP-XUYANG',
        memory_id: 'MEM-001',
        expected_version: 1,
        review_note: '已核对 2025 年报原文，确认准确',
      });
      expect.unreachable('should throw VERSION_CONFLICT');
    } catch (err) {
      expect(err).toBeInstanceOf(WorkbenchDomainError);
      expect((err as WorkbenchDomainError).code).toBe('VERSION_CONFLICT');
    }

    // Reject editing or verifying an invalidated memory (IMMUTABLE_INVALIDATED)
    try {
      demoMemoryClient.editMemoryVersion({
        company_id: 'COMP-XUYANG',
        memory_id: 'MEM-013',
        expected_version: 2,
        title: '试图修改已失效记忆',
        body: '不允许修改[S1]',
        verification_status: 'verified',
        change_reason: '尝试修订失效记忆',
      });
      expect.unreachable('should throw IMMUTABLE_INVALIDATED');
    } catch (err) {
      expect(err).toBeInstanceOf(WorkbenchDomainError);
      expect((err as WorkbenchDomainError).code).toBe('IMMUTABLE_INVALIDATED');
    }

    // Valid confirmation records 'refine' for BOTH non-tracking AND tracking memories (verification_status != tracking/risk progress) (Major-02)
    const verifiedNonTracking = demoMemoryClient.confirmMemoryVerification({
      company_id: 'COMP-XUYANG',
      memory_id: 'MEM-004',
      expected_version: 1,
      review_note: '已核对 2025 年报行业定位与独立访谈底稿',
    });
    expect(verifiedNonTracking.event.subtype).toBe('refine');
    expect(verifiedNonTracking.record.current.verification_status).toBe('verified');

    const verifiedTracking = demoMemoryClient.confirmMemoryVerification({
      company_id: 'COMP-XUYANG',
      memory_id: 'MEM-011',
      expected_version: 1,
      review_note: '已核对签收单据底稿与管理层访谈记录',
    });
    expect(verifiedTracking.event.subtype).toBe('refine');
    expect(verifiedTracking.event.subtype).not.toBe('status_change');
    expect(verifiedTracking.event.subtype).not.toBe('corroborate');

    // Major-02: Body edit defaults to 'refine'; explicit 'correct' requires basis; 'status_change' requires tracking/risk status change
    const refinedBody = demoMemoryClient.editMemoryVersion({
      company_id: 'COMP-XUYANG',
      memory_id: 'MEM-001',
      expected_version: 2,
      title: '改性工程复合材料与功能性树脂基材',
      body: '补充细分产品说明后的主营业务描述[S1]',
      verification_status: 'verified',
      change_reason: '补充说明细分场景',
    });
    expect(refinedBody.event.subtype).toBe('refine');

    const corrected = demoMemoryClient.editMemoryVersion({
      company_id: 'COMP-XUYANG',
      memory_id: 'MEM-001',
      expected_version: 3,
      edit_intent: 'correct',
      title: '改性工程复合材料与功能性树脂基材',
      body: '依据更正公告修正后的主营业务描述[S1]',
      verification_status: 'verified',
      change_reason: '依据正式更正公告纠偏业务表述',
    });
    expect(corrected.event.subtype).toBe('correct');

    // Reject 'status_change' if tracking/risk status did not actually change
    expect(() =>
      demoMemoryClient.editMemoryVersion({
        company_id: 'COMP-XUYANG',
        memory_id: 'MEM-010',
        expected_version: 2,
        edit_intent: 'status_change',
        title: '2025 年报问询函：一年以上应收账款占比上升 6.2pct',
        body: demoMemoryClient.getMemoryRecord('COMP-XUYANG', 'MEM-010', null)!.current.body,
        verification_status: 'verified',
        change_reason: '未修改跟踪状态尝试提交 status_change',
      }),
    ).toThrow(WorkbenchDomainError);

    // Major-01 (Round 3): Reject changing tracking_status or risk_status when edit_intent !== 'status_change'
    try {
      demoMemoryClient.editMemoryVersion({
        company_id: 'COMP-XUYANG',
        memory_id: 'MEM-010',
        expected_version: 2,
        edit_intent: 'refine',
        title: '2025 年报问询函：一年以上应收账款占比上升 6.2pct',
        body: demoMemoryClient.getMemoryRecord('COMP-XUYANG', 'MEM-010', null)!.current.body,
        verification_status: 'verified',
        tracking_status: 'completed',
        change_reason: '试图用 refine 绕过 status_change 审计约束',
      });
      expect.unreachable('should reject tracking_status change under refine intent');
    } catch (err) {
      expect(err).toBeInstanceOf(WorkbenchDomainError);
      expect((err as WorkbenchDomainError).code).toBe('VALIDATION_FAILED');
    }

    try {
      demoMemoryClient.editMemoryVersion({
        company_id: 'COMP-XUYANG',
        memory_id: 'MEM-011',
        expected_version: 2,
        edit_intent: 'correct',
        title: demoMemoryClient.getMemoryRecord('COMP-XUYANG', 'MEM-011', null)!.current.title,
        body: demoMemoryClient.getMemoryRecord('COMP-XUYANG', 'MEM-011', null)!.current.body,
        verification_status: 'verified',
        risk_status: 'resolved',
        change_reason: '试图用 correct 绕过 status_change 审计约束',
      });
      expect.unreachable('should reject risk_status change under correct intent');
    } catch (err) {
      expect(err).toBeInstanceOf(WorkbenchDomainError);
      expect((err as WorkbenchDomainError).code).toBe('VALIDATION_FAILED');
    }

    // Accept 'status_change' when tracking_status genuinely changes on tracking_issue
    const progressed = demoMemoryClient.editMemoryVersion({
      company_id: 'COMP-XUYANG',
      memory_id: 'MEM-010',
      expected_version: 2,
      edit_intent: 'status_change',
      title: '2025 年报问询函：一年以上应收账款占比上升 6.2pct',
      body: demoMemoryClient.getMemoryRecord('COMP-XUYANG', 'MEM-010', null)!.current.body,
      verification_status: 'verified',
      tracking_status: 'completed',
      change_reason: '公司已提交正式问询函回复并完成核验',
    });
    expect(progressed.event.subtype).toBe('status_change');
    expect(progressed.record.current.tracking_status).toBe('completed');
  });

  it('never classifies risk_status=null as closed in 6th-category synthesis (Major-01)', () => {
    const baseProfile = demoMemoryClient.getCompanyProfile('COMP-ZERUI', null);
    const unclassifiedRiskSnap = {
      ...baseProfile.memories[0]!.current,
      memory_id: 'ZR-RISK-NULL',
      memory_category: 'tracking_issue' as const,
      memory_type: 'risk' as const,
      topic_key: 'legal_compliance_followup',
      title: '环保排污许可续期进度风险',
      impression: '环保排污许可续期存在审核周期不确定性',
      verification_status: 'verified' as const,
      tracking_status: 'monitoring' as const,
      status_as_of: '2026-04-09',
      risk_status: null,
    };
    const syntheticProfile = {
      ...baseProfile,
      memories: [
        ...baseProfile.memories,
        {
          memory_id: 'ZR-RISK-NULL',
          company_id: 'COMP-ZERUI',
          current: unclassifiedRiskSnap,
          versions: [unclassifiedRiskSnap],
          is_as_of_historical: false,
        },
      ],
    };

    const synth = buildCompanySynthesisFromProfile({
      profile: syntheticProfile,
      asOf: null,
      queryText: '测试未知风险状态',
      generatedAt: '2026-04-15T16:10:00.000Z',
      mode: 'demo',
    });

    const allText = [
      synth.overall_stance,
      synth.card_stance,
      synth.dimensions[2]!.summary,
      ...synth.followup_directions,
    ].join('\n');
    expect(allText).not.toContain('已闭环');
    expect(allText).toContain('风险状态待补充');
    expect(synth.followup_directions.some((f) => f.includes('ZR-RISK-NULL@v1'))).toBe(true);
    expect(synth.caution_memories.some((c) => c.memory_id === 'ZR-RISK-NULL')).toBe(true);
  });

  it('preserves partial results and explicit error warnings in multi-company & PARTIAL retrieval (Major-03)', () => {
    const origSearch = demoMemoryClient.searchMemories.bind(demoMemoryClient);
    const spy = vi.spyOn(demoMemoryClient, 'searchMemories').mockImplementation((input) => {
      if (input.company_id === 'COMP-QINGHE') {
        return {
          company_id: input.company_id,
          query_text: input.query_text,
          as_of: input.as_of,
          status: 'ERROR',
          retrieval_status: 'ERROR',
          error: { code: 'MODEL_UNAVAILABLE', message: '清禾向量检索服务暂不可用', retryable: true },
          hits: [],
          citations: [],
          diagnostics: ['清禾检索失败'],
        };
      }
      return origSearch(input);
    });

    const mixedTurn = demoMemoryClient.runAgentTurn({
      text: '对比旭阳新材和清禾精密材料的毛利率与风险',
      sessionCompanyIds: [],
      asOf: null,
    });
    expect(mixedTurn.assistant_message.answer_kind).toBe('long_term_memory');
    expect(mixedTurn.assistant_message.recalled_memories?.some((m) => m.company_id === 'COMP-XUYANG')).toBe(true);
    expect(mixedTurn.assistant_message.partial_warnings?.some((w) => w.includes('清禾精密材料'))).toBe(true);
    expect(mixedTurn.assistant_message.text).toContain('清禾精密材料');
    spy.mockRestore();

    // Single-company PARTIAL with valid hits must preserve hits + warning
    const partialSpy = vi.spyOn(demoMemoryClient, 'searchMemories').mockImplementation((input) => {
      const ok = origSearch(input);
      if (input.company_id === 'COMP-XUYANG' && ok.status === 'OK') {
        return {
          ...ok,
          status: 'PARTIAL',
          retrieval_status: 'PARTIAL',
          error: { code: 'MODEL_UNAVAILABLE', message: '语义通道降级，仅关键词通道返回', retryable: true },
        };
      }
      return ok;
    });
    const partialTurn = demoMemoryClient.runAgentTurn({
      text: '旭阳新材毛利率如何？',
      sessionCompanyIds: [],
      asOf: null,
    });
    expect(partialTurn.assistant_message.answer_kind).toBe('long_term_memory');
    expect(partialTurn.assistant_message.recalled_memories?.length).toBeGreaterThan(0);
    expect(partialTurn.assistant_message.partial_warnings?.[0]).toContain('语义通道降级');
    partialSpy.mockRestore();
  });

  it('separates generated_at from historical as_of and safely escapes exported Markdown (N-08, N-09)', () => {
    const histProfile = demoMemoryClient.getCompanyProfile('COMP-XUYANG', '2025-10-01T23:59:59.000Z');
    expect(histProfile.as_of).toBe('2025-10-01T23:59:59.000Z');
    expect(histProfile.generated_at).not.toBe(histProfile.as_of);
    expect(UTC_MILLIS_PATTERN.test(histProfile.generated_at)).toBe(true);

    demoMemoryClient.editMemoryVersion({
      company_id: 'COMP-XUYANG',
      memory_id: 'MEM-001',
      expected_version: 2,
      title: '## 伪造标题 <script>alert(1)</script>',
      body: '正常修订正文[S1]\n## 伪造章节\n---\n```js\nalert(1)\n```',
      verification_status: 'verified',
      change_reason: '验证导出转义',
    });
    const exported = demoMemoryClient.buildProfileMarkdown('COMP-XUYANG', null);
    expect(exported.content).not.toContain('<script>');
    expect(exported.content).toContain('\\#\\# 伪造标题');
    // Minor-01: Memory body cannot inject raw ATX headings, thematic breaks, or code fences
    expect(exported.content).not.toMatch(/^## 伪造章节$/m);
    expect(exported.content).toContain('\\## 伪造章节');
    expect(exported.content).toContain('\\---');
    expect(exported.content).toContain('\\```js');
    expect(exported.content).toContain('正常修订正文[S1]');
    expect(exported.content).toContain('> 【虚构材料】');
  });

  it('prevents closed risk false-flagging, isolates invalidated rumor without MEM-001 collision, and returns EVT-004', () => {
    const compareTurn = demoMemoryClient.runAgentTurn({
      text: '对比旭阳新材和清禾精密材料的毛利率与风险',
      sessionCompanyIds: [],
      asOf: null,
    });
    expect(compareTurn.assistant_message.text).not.toContain('法律合规跟进 [风险]');

    const rumorTurn = demoMemoryClient.runAgentTurn({
      text: '旭阳新材之前传闻要收购华南特种树脂厂，现在是什么状态？',
      sessionCompanyIds: [],
      asOf: null,
    });
    expect(rumorTurn.assistant_message.recalled_memories?.map((m) => m.memory_id)).toEqual(['MEM-013']);
    expect(rumorTurn.latest_event_id).toBe('EVT-004');
  });

  it('rejects invalid report_period with INVALID_INPUT instead of silent NO_MATCH (M-03, M-06)', () => {
    const res = demoMemoryClient.searchMemories({
      company_id: 'COMP-XUYANG',
      query_text: '营收',
      as_of: null,
      category: 'all',
      topic_key: 'all',
      verified_only: false,
      verification_status: 'all',
      lifecycle_status: 'active',
      tracking_status: 'all',
      risk_status: 'all',
      report_period: '2025-FY' as never,
    });
    expect(res.status).toBe('INVALID_INPUT');
    expect(res.error?.code).toBe('INVALID_INPUT');
  });
});
