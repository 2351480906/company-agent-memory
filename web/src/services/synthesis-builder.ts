/**
 * Pure, temporally isolated 6th-category Company Synthesis builder.
 * Every output field (overall_stance, card_stance, dimensions, caution_memories,
 * followup_directions, source_memories) is strictly derived from the as_of-filtered
 * active memory snapshots — zero hardcoded future facts or cross-cutoff leakage.
 */

import type {
  CompanyProfileView,
  CompanySynthesisView,
  CuratedSynthesisRecord,
  MemorySnapshotView,
  SynthesisCitationRef,
  SynthesisDimensionView,
  SynthesisHighlightTerm,
} from './memory-client.js';
import {
  CATEGORY_MAP,
  isActiveRisk,
  RISK_LABELS,
  TOPIC_MAP,
  TRACKING_LABELS,
  VERIFICATION_LABELS,
} from './taxonomy.js';
import { compareUtcTimestamps, isTimestampAtOrBefore } from './validation.js';

function toSynthesisRef(snap: MemorySnapshotView): SynthesisCitationRef {
  return {
    memory_id: snap.memory_id,
    version: snap.version,
    title: snap.title,
    category: snap.memory_category,
    topic_key: snap.topic_key,
    verification_status: snap.verification_status,
    risk_status: snap.risk_status,
  };
}

function snapSummary(snap: MemorySnapshotView): string {
  return (snap.impression ?? snap.title).replace(/[。；;]+$/, '');
}

function stripBracketPrefix(text: string): string {
  return text
    .replace(/^【[^】]+】\s*/, '')
    .replace(/^(?:独立风险观察|核心风险|风险跟踪|风险盯防|监管关注)[:：]\s*/, '')
    .trim();
}

function firstShortClause(text: string, maxChars: number): string {
  const clean = stripBracketPrefix(text).replace(/[。；;]+$/, '').trim();
  const firstPart = clean.split(/[，；;]|(?<!\d),(?!\d)/)[0]?.trim() || clean;
  if (firstPart.length <= maxChars) return firstPart;
  return `${firstPart.slice(0, maxChars - 1)}…`;
}

function clampSentence(text: string, maxChars: number): string {
  const normalized = text.replace(/[。；;]+$/, '');
  if (normalized.length <= maxChars) return `${normalized}。`;
  return `${normalized.slice(0, maxChars - 1)}…`;
}

export function buildCompanySynthesisFromProfile(params: {
  profile: CompanyProfileView;
  asOf: string | null;
  queryText: string;
  generatedAt: string;
  mode: 'demo' | 'production';
  curated?: CuratedSynthesisRecord | undefined;
}): CompanySynthesisView {
  const { profile, asOf, queryText, generatedAt, mode, curated } = params;
  const activeSnaps = profile.memories.map((rec) => rec.current);
  const byCategory = (cat: MemorySnapshotView['memory_category']) =>
    activeSnaps.filter((snap) => snap.memory_category === cat);

  const profileSnaps = byCategory('company_profile');
  const finSnaps = byCategory('financial_characteristics');
  const eventSnaps = byCategory('major_event');
  const trackSnaps = byCategory('tracking_issue');
  const reviewSnaps = byCategory('review_record');

  const citedMap = new Map<string, SynthesisCitationRef>();
  const collectRefs = (snaps: MemorySnapshotView[]): SynthesisCitationRef[] => {
    const refs = snaps.map(toSynthesisRef);
    for (const ref of refs) {
      citedMap.set(`${ref.memory_id}@v${ref.version}`, ref);
    }
    return refs;
  };

  // Explicit 3-way risk partition: NEVER classify null risk_status as closed! (Major-01)
  const activeRiskSnaps = activeSnaps.filter((s) => isActiveRisk(s.memory_type, s.risk_status));
  const closedRiskSnaps = activeSnaps.filter(
    (s) =>
      s.memory_type === 'risk' &&
      (s.risk_status === 'resolved' || s.risk_status === 'not_substantiated'),
  );
  const unclassifiedRiskSnaps = activeSnaps.filter(
    (s) => s.memory_type === 'risk' && s.risk_status == null,
  );

  const cautionSnaps = activeSnaps.filter(
    (snap) =>
      snap.verification_status === 'disputed' ||
      snap.verification_status === 'unverified' ||
      snap.verification_status === 'pending' ||
      (snap.memory_type === 'risk' && snap.risk_status == null),
  );
  const cautionMemories = cautionSnaps.map(toSynthesisRef);

  const disputedSnaps = activeSnaps.filter((s) => s.verification_status === 'disputed');
  const unverifiedOrPendingSnaps = activeSnaps.filter(
    (s) => s.verification_status === 'unverified' || s.verification_status === 'pending',
  );
  const nonRiskTrackSnaps = trackSnaps.filter((s) => s.memory_type !== 'risk');

  const p0Gaps = profile.information_gaps.filter((g) => g.is_core_p0);
  const otherGaps = profile.information_gaps.filter((g) => !g.is_core_p0).slice(0, 6);
  const gapTexts = [
    ...p0Gaps.map((g) => `[核心 P0 缺口] ${CATEGORY_MAP[g.category].shortLabel} · ${g.label}：暂无足够资料`),
    ...otherGaps.map((g) => `[待补充主题] ${CATEGORY_MAP[g.category].shortLabel} · ${g.label}`),
  ];

  // Build concise card_stance purely from as_of-visible snapshots (no future facts)
  const cardParts: string[] = [];
  if (finSnaps[0]) {
    cardParts.push(snapSummary(finSnaps[0]));
  } else if (profileSnaps[0]) {
    cardParts.push(snapSummary(profileSnaps[0]));
  }
  if (disputedSnaps[0]) {
    cardParts.push(`${TOPIC_MAP[disputedSnaps[0].topic_key]?.label ?? '关键口径'}存疑`);
  } else if (activeRiskSnaps[0]) {
    cardParts.push(snapSummary(activeRiskSnaps[0]));
  } else if (unclassifiedRiskSnaps[0]) {
    cardParts.push(`${snapSummary(unclassifiedRiskSnaps[0])}（风险状态待补充）`);
  } else if (unverifiedOrPendingSnaps[0]) {
    cardParts.push(snapSummary(unverifiedOrPendingSnaps[0]));
  } else if (closedRiskSnaps[0]) {
    cardParts.push('历史合规线索复测闭环');
  } else if (profileSnaps[1]) {
    cardParts.push(snapSummary(profileSnaps[1]));
  }
  const fallbackCardStance =
    cardParts.length > 0
      ? clampSentence(cardParts.join('；'), 44)
      : '当前截止时点已沉淀基础档案，核心财务与跟踪记忆待补充。';

  // Curated as_of-isolated institutional synthesis path:
  // Strict runtime defense-in-depth — ONLY used when curated.as_of matches, generated_at <= as_of,
  // basis_memories is non-empty, and EVERY referenced (memory_id, version) matches a currently active
  // snapshot at this as_of cutoff. Any version drift, invalidation, or missing basis cleanly falls
  // back to live deterministic generation so stale prose is NEVER returned with silently dropped refs.
  const canUseCurated = (() => {
    if (!curated) return false;
    const asOfMatches =
      asOf === null
        ? curated.as_of === null
        : curated.as_of !== null && compareUtcTimestamps(curated.as_of, asOf) === 0;
    if (!asOfMatches) return false;
    if (asOf !== null && !isTimestampAtOrBefore(curated.generated_at, asOf)) return false;
    if (!curated.basis_memories || curated.basis_memories.length === 0) return false;
    const snapById = new Map(activeSnaps.map((s) => [s.memory_id, s]));
    const matchesActiveExact = (ref: { memory_id: string; version: number }): boolean => {
      const snap = snapById.get(ref.memory_id);
      return Boolean(snap && snap.lifecycle_status === 'active' && snap.version === ref.version);
    };
    if (!curated.basis_memories.every(matchesActiveExact)) return false;
    for (const fu of curated.follow_up_focus) {
      if (fu.basis_memories && !fu.basis_memories.every(matchesActiveExact)) {
        return false;
      }
    }
    return true;
  })();

  if (curated && canUseCurated) {
    const snapById = new Map(activeSnaps.map((s) => [s.memory_id, s]));
    const basisSnaps = curated.basis_memories
      .map((ref) => snapById.get(ref.memory_id))
      .filter((s): s is MemorySnapshotView => s !== undefined);

    const curatedHighlightSnaps = basisSnaps.filter(
      (s) =>
        (s.memory_category === 'company_profile' || s.memory_category === 'financial_characteristics') &&
        s.verification_status === 'verified',
    );
    const curatedRiskSnaps = basisSnaps.filter(
      (s) =>
        s.memory_type === 'risk' ||
        s.verification_status === 'disputed' ||
        s.verification_status === 'pending' ||
        s.verification_status === 'unverified' ||
        s.memory_category === 'major_event' ||
        s.topic_key === 'concentration_dependence' ||
        s.topic_key === 'profitability' ||
        s.topic_key === 'cash_flow',
    );
    const explicitFollowupSnaps = curated.follow_up_focus.flatMap((fu) =>
      (fu.basis_memories ?? [])
        .map((ref) => snapById.get(ref.memory_id))
        .filter((s): s is MemorySnapshotView => s !== undefined),
    );
    const curatedFollowupSnaps =
      explicitFollowupSnaps.length > 0
        ? explicitFollowupSnaps
        : basisSnaps.filter(
            (s) => s.memory_category === 'tracking_issue' || s.memory_category === 'review_record',
          );

    const hiCitations = collectRefs(
      curatedHighlightSnaps.length > 0
        ? curatedHighlightSnaps
        : [...profileSnaps.slice(0, 2), ...finSnaps.slice(0, 2)],
    );
    const riskCitations = collectRefs(
      curatedRiskSnaps.length > 0
        ? curatedRiskSnaps
        : [
            ...disputedSnaps,
            ...activeRiskSnaps,
            ...unclassifiedRiskSnaps,
            ...unverifiedOrPendingSnaps.slice(0, 2),
          ],
    );
    const followupCitations = collectRefs(
      curatedFollowupSnaps.length > 0 ? curatedFollowupSnaps : [...trackSnaps, ...reviewSnaps],
    );
    // Ensure all basis snapshots and caution snapshots are recorded in source_memories
    collectRefs(basisSnaps);
    collectRefs(cautionSnaps);

    const followUpTexts = curated.follow_up_focus.map((fu) => fu.text);
    const curatedDimensions: SynthesisDimensionView[] = [
      {
        key: 'highlights',
        title: '核心亮点',
        summary:
          curated.highlights.length > 0
            ? curated.highlights.join(' ')
            : '当前截止时点已沉淀基础经营与画像信息。',
        highlights: curated.highlights,
        citations: hiCitations,
      },
      {
        key: 'risks_and_concerns',
        title: '主要风险与关注',
        summary:
          curated.risks_and_concerns.length > 0
            ? curated.risks_and_concerns.join(' ')
            : '当前截止时点暂未发现未决争议或活跃风险。',
        highlights: curated.risks_and_concerns,
        citations: riskCitations,
      },
      {
        key: 'follow_up_focus',
        title: '后续关注重点',
        summary:
          followUpTexts.length > 0
            ? followUpTexts.join(' ')
            : '建议结合后续定期报告与披露文件持续观察。',
        highlights: followUpTexts,
        citations: followupCitations,
      },
    ];

    if (reviewSnaps.length > 0) {
      curatedDimensions.push({
        key: 'review_and_followup',
        title: '审查底稿与核查衔接',
        summary: reviewSnaps.map(snapSummary).join('；') + '。',
        highlights: reviewSnaps.map((s) => `${s.work_time ?? '近期'}：${snapSummary(s)}`),
        citations: collectRefs(reviewSnaps),
      });
    }

    // Bind follow-up citations ONLY from each item's explicit basis_memories (never by array index!)
    const curatedFollowups: string[] = [];
    for (const fu of curated.follow_up_focus) {
      const cleanText = fu.text.replace(/[。；;]+$/, '');
      const itemSnaps = (fu.basis_memories ?? [])
        .map((ref) => snapById.get(ref.memory_id))
        .filter((s): s is MemorySnapshotView => s !== undefined);
      if (itemSnaps.length > 0) {
        collectRefs(itemSnaps);
        const refTags = itemSnaps.map((s) => `${s.memory_id}@v${s.version}`).join('、');
        curatedFollowups.push(`${cleanText}（${refTags}）。`);
      } else {
        curatedFollowups.push(`${cleanText}。`);
      }
    }

    return {
      company_id: profile.company.company_id,
      as_of: asOf,
      generated_at: curated.generated_at,
      query_text: queryText,
      is_derived_non_memory: true,
      disclaimer:
        mode === 'demo'
          ? '按需生成的第六类派生综合分析，非正式长期记忆；不写入正式记忆库与演进记录，不自动新增风险或修改任何核验/风险状态。当前为前端预联调版本，未接入真实大模型。'
          : '按需生成的第六类派生综合分析，非正式长期记忆；不写入正式记忆库与演进记录，不自动新增风险或修改任何核验/风险状态。',
      company_theme: curated.company_theme,
      ...(curated.highlight_terms && curated.highlight_terms.length > 0
        ? { highlight_terms: curated.highlight_terms }
        : {}),
      card_stance: curated.card_stance ?? fallbackCardStance,
      overall_stance: curated.overall_stance,
      dimensions: curatedDimensions,
      caution_memories: cautionMemories,
      information_gaps: gapTexts,
      followup_directions: curatedFollowups,
      source_memories: Array.from(citedMap.values()).map((ref) => ({
        memory_id: ref.memory_id,
        version: ref.version,
      })),
    };
  }

  const dimensions: SynthesisDimensionView[] = [
    {
      key: 'overall_posture',
      title: '业务与经营脉络',
      summary:
        profileSnaps.length > 0 || finSnaps.length > 0
          ? [
              ...profileSnaps.slice(0, 2).map(snapSummary),
              ...finSnaps.slice(0, 2).map(snapSummary),
            ].join('；') + '。'
          : '当前截止时点下基础画像材料有限，尚不足以形成完整经营态势判断。',
      highlights: [
        ...profileSnaps.slice(0, 2).map(
          (s) => `${TOPIC_MAP[s.topic_key]?.label ?? s.topic_key}：${snapSummary(s)}`,
        ),
        ...finSnaps.slice(0, 2).map(
          (s) => `${TOPIC_MAP[s.topic_key]?.label ?? s.topic_key}：${snapSummary(s)}`,
        ),
      ],
      citations: collectRefs([...profileSnaps.slice(0, 2), ...finSnaps.slice(0, 2)]),
    },
    {
      key: 'cross_dimension_clues',
      title: '关键事项与跟踪进展',
      summary:
        trackSnaps.length > 0 || eventSnaps.length > 0
          ? [
              ...eventSnaps.slice(0, 2).map(snapSummary),
              ...trackSnaps.slice(0, 2).map(snapSummary),
            ].join('；') + '。'
          : '当前截止时点尚无重大事项更新或持续跟踪记录，建议随定期报告持续监测。',
      highlights: [
        ...eventSnaps.map(
          (s) => `${TOPIC_MAP[s.topic_key]?.label ?? s.topic_key}：${snapSummary(s)}`,
        ),
        ...trackSnaps.map(
          (s) =>
            `${TOPIC_MAP[s.topic_key]?.label ?? s.topic_key}（${TRACKING_LABELS[s.tracking_status ?? 'unknown']}）：${snapSummary(s)}`,
        ),
      ],
      citations: collectRefs([...eventSnaps, ...trackSnaps]),
    },
    {
      key: 'highlights_and_disputes',
      title: '争议分歧与风险边界',
      summary:
        disputedSnaps.length > 0 || activeRiskSnaps.length > 0 || unclassifiedRiskSnaps.length > 0
          ? [
              ...disputedSnaps.map((s) => `口径争议：${snapSummary(s)}`),
              ...activeRiskSnaps.map((s) => `风险跟踪：${snapSummary(s)}`),
              ...unclassifiedRiskSnaps.map((s) => `风险状态待补充：${snapSummary(s)}`),
            ].join('；') + '。'
          : cautionMemories.length > 0
            ? [
                '当前无活跃争议或未闭环风险，但存在待复核或未核实项',
                ...unverifiedOrPendingSnaps
                  .slice(0, 2)
                  .map((s) => `${snapSummary(s)}（${VERIFICATION_LABELS[s.verification_status]}）`),
              ].join('：') + '。'
            : closedRiskSnaps.length > 0
              ? `当前引用记忆均已核实，历史风险线索已闭环（${closedRiskSnaps.map(snapSummary).join('；')}），暂未发现未决争议或活跃风险。`
              : '当前引用记忆均已核实，暂未发现未决争议或活跃风险。',
      highlights:
        cautionMemories.length > 0
          ? cautionMemories.map((ref) => {
              const riskTag = ref.risk_status
                ? ` · ${RISK_LABELS[ref.risk_status]}`
                : activeSnaps.find((s) => s.memory_id === ref.memory_id)?.memory_type === 'risk'
                  ? ' · 风险状态待补充'
                  : '';
              return `[${VERIFICATION_LABELS[ref.verification_status]}${riskTag}] ${ref.title}`;
            })
          : ['当前截止时点无争议或未核实项。'],
      citations: collectRefs(
        activeSnaps.filter(
          (s) =>
            s.verification_status === 'disputed' ||
            s.memory_type === 'risk' ||
            s.verification_status === 'pending' ||
            s.verification_status === 'unverified',
        ),
      ),
    },
    {
      key: 'review_and_followup',
      title: '审查底稿与后续核查重点',
      summary:
        reviewSnaps.length > 0
          ? reviewSnaps.map(snapSummary).join('；') + '。'
          : '当前截止时点暂无人工审查意见记录，可优先补齐核心 P0 信息缺口。',
      highlights:
        reviewSnaps.length > 0
          ? reviewSnaps.map((s) => `${s.work_time ?? '近期'}：${snapSummary(s)}`)
          : ['建议优先补充盈利能力、现金流及股权治理等核心公告材料。'],
      citations: collectRefs([...reviewSnaps]),
    },
  ];

  // Build restrained, institutional, 2-sentence fallback overall_stance purely from as_of-visible snapshots
  const openNonRiskTrackSnaps = nonRiskTrackSnaps.filter(
    (s) =>
      s.tracking_status === 'pending' ||
      s.tracking_status === 'in_progress' ||
      s.tracking_status === 'waiting' ||
      s.tracking_status === 'monitoring',
  );
  const terminatedTrackSnaps = trackSnaps.filter((s) => s.tracking_status === 'terminated');
  const hasDelisting = activeSnaps.some((s) =>
    /(?:强制退市|终止上市|已摘牌|摘牌退市)/.test(`${s.title} ${s.impression ?? ''}`),
  );
  const hasCoreBase = profileSnaps.length + finSnaps.length >= 4;

  // 1. Calm thematic anchor (shown beside 综合观察 tag)
  let companyTheme: string;
  if (disputedSnaps.length > 0) {
    companyTheme = '多源口径分歧核验与风险跟踪';
  } else if (hasDelisting) {
    companyTheme = '历史强制退市复盘与合规归档';
  } else if (terminatedTrackSnaps.length > 0 && activeRiskSnaps.length > 0) {
    companyTheme = '重大事项终止后的存量风险跟踪';
  } else if (activeRiskSnaps.length > 0 && hasCoreBase) {
    companyTheme = '主业经营稳健与合规风险核查';
  } else if (activeRiskSnaps.length > 0) {
    companyTheme = '存在未闭环风险的审慎观察';
  } else if (unclassifiedRiskSnaps.length > 0) {
    companyTheme = '待定性风险线索的进一步核查';
  } else if (openNonRiskTrackSnaps.length > 0) {
    companyTheme = '经营态势平稳与重点事项推进';
  } else if (closedRiskSnaps.length > 0) {
    companyTheme = '历史风险已闭环的平稳经营态势';
  } else if (unverifiedOrPendingSnaps.length > 0) {
    companyTheme = '基础经营平稳与待复核事项核验';
  } else {
    companyTheme = '整体经营态势平稳';
  }

  // 2. Sentence 1: concise foundation from verified profile + financial lead
  const verifiedProfileLead =
    profileSnaps.find((s) => s.topic_key === 'main_business' && s.verification_status === 'verified') ??
    profileSnaps.find((s) => s.topic_key === 'industry_position' && s.verification_status === 'verified') ??
    profileSnaps.find((s) => s.verification_status === 'verified') ??
    profileSnaps[0];
  const verifiedFinLead =
    finSnaps.find((s) => s.topic_key === 'revenue_performance' && s.verification_status === 'verified') ??
    finSnaps.find((s) => s.topic_key === 'profitability' && s.verification_status === 'verified') ??
    finSnaps.find((s) => s.verification_status === 'verified');

  const baseClauses: string[] = [];
  if (verifiedProfileLead) {
    baseClauses.push(firstShortClause(snapSummary(verifiedProfileLead), 28));
  }
  if (verifiedFinLead) {
    baseClauses.push(firstShortClause(snapSummary(verifiedFinLead), 28));
  }
  const sentence1 =
    baseClauses.length > 0
      ? `公司${baseClauses.join('，')}。`
      : `${profile.company.name}当前基础画像与经营资料仍在持续沉淀中。`;

  // 3. Sentence 2: restrained written assessment of primary focus & boundary
  const primaryFocus =
    disputedSnaps[0] ??
    activeRiskSnaps[0] ??
    unclassifiedRiskSnaps[0] ??
    terminatedTrackSnaps[0] ??
    openNonRiskTrackSnaps[0] ??
    unverifiedOrPendingSnaps[0];

  const fallbackHighlightTerms: SynthesisHighlightTerm[] = [];
  let sentence2: string;
  if (primaryFocus) {
    const focusPhrase = firstShortClause(primaryFocus.title || snapSummary(primaryFocus), 22);
    if (primaryFocus.verification_status === 'disputed') {
      sentence2 = `当前存在多源口径分歧，须优先核验${focusPhrase}相关证据边界。`;
      fallbackHighlightTerms.push({ text: '多源口径分歧', tone: 'risk' });
      fallbackHighlightTerms.push({ text: focusPhrase, tone: 'risk' });
    } else if (hasDelisting) {
      sentence2 = `公司已触及强制退市情形，${focusPhrase}已转入历史合规复盘。`;
      fallbackHighlightTerms.push({ text: '强制退市', tone: 'risk' });
      fallbackHighlightTerms.push({ text: focusPhrase, tone: 'risk' });
    } else if (isActiveRisk(primaryFocus.memory_type, primaryFocus.risk_status)) {
      sentence2 = `当前仍存在未闭环风险，${focusPhrase}及后续核查进展仍需持续关注。`;
      fallbackHighlightTerms.push({ text: '未闭环风险', tone: 'risk' });
      fallbackHighlightTerms.push({ text: focusPhrase, tone: 'risk' });
    } else if (primaryFocus.tracking_status === 'terminated') {
      sentence2 = `前期核心事项已终止，后续重点转向${focusPhrase}及存量影响评估。`;
      fallbackHighlightTerms.push({ text: focusPhrase, tone: 'tracking' });
    } else if (
      primaryFocus.verification_status === 'pending' ||
      primaryFocus.verification_status === 'unverified'
    ) {
      sentence2 = `当前无未决争议或活跃风险，但${focusPhrase}尚待后续披露进一步复核。`;
      fallbackHighlightTerms.push({ text: focusPhrase, tone: 'tracking' });
    } else {
      sentence2 = `整体态势相对稳健，后续持续跟踪${focusPhrase}的落实进展。`;
      fallbackHighlightTerms.push({ text: focusPhrase, tone: 'tracking' });
    }
  } else if (closedRiskSnaps.length > 0) {
    sentence2 = '当前引用记忆均已核实，前期风险线索已闭环，当前无未决争议或活跃风险。';
    fallbackHighlightTerms.push({ text: '已闭环', tone: 'positive' });
  } else {
    sentence2 = '当前引用记忆均已核实，当前无未决争议或活跃风险。';
    fallbackHighlightTerms.push({ text: '均已核实', tone: 'positive' });
  }

  const overallStance = `${sentence1}${sentence2}`;

  // Build followups where EVERY single item traces directly to an as_of-available memory_id@version or P0 gap
  const followups: string[] = [];
  const pushTraceableFollowup = (snap: MemorySnapshotView, prefix: string) => {
    collectRefs([snap]);
    followups.push(`${prefix}：${snapSummary(snap)}（${snap.memory_id}@v${snap.version}）。`);
  };

  for (const s of disputedSnaps.slice(0, 2)) {
    pushTraceableFollowup(s, '核验争议口径分歧');
  }
  for (const s of nonRiskTrackSnaps.slice(0, 2)) {
    pushTraceableFollowup(s, `跟进跟踪进展（${TRACKING_LABELS[s.tracking_status ?? 'unknown']}）`);
  }
  for (const s of activeRiskSnaps.slice(0, 2)) {
    pushTraceableFollowup(s, `持续跟踪风险假设（${RISK_LABELS[s.risk_status ?? 'identified']}）`);
  }
  for (const s of unclassifiedRiskSnaps.slice(0, 2)) {
    pushTraceableFollowup(s, '补充确认风险状态');
  }
  for (const s of unverifiedOrPendingSnaps
    .filter((item) => item.memory_type !== 'risk')
    .slice(0, 2)) {
    if (followups.length >= 3) break;
    pushTraceableFollowup(s, `补充核验${VERIFICATION_LABELS[s.verification_status]}线索`);
  }
  for (const s of eventSnaps.slice(0, 1)) {
    if (followups.length >= 3) break;
    if (!followups.some((f) => f.includes(`${s.memory_id}@v${s.version}`))) {
      pushTraceableFollowup(s, '跟踪重大事项后续影响');
    }
  }
  for (const s of reviewSnaps.slice(0, 1)) {
    if (followups.length >= 4) break;
    if (!followups.some((f) => f.includes(`${s.memory_id}@v${s.version}`))) {
      pushTraceableFollowup(s, '落实审查底稿后续安排');
    }
  }
  if (followups.length < 2 && p0Gaps.length > 0) {
    const gapList = p0Gaps
      .slice(0, 3)
      .map((g) => g.label)
      .join('、');
    followups.push(`补齐当前截止时点下的核心 P0 信息缺口：${gapList}（基于当前已覆盖记忆盘点）。`);
  }

  const allSourceMemories = Array.from(citedMap.values()).map((ref) => ({
    memory_id: ref.memory_id,
    version: ref.version,
  }));

  return {
    company_id: profile.company.company_id,
    as_of: asOf,
    generated_at: generatedAt,
    query_text: queryText,
    is_derived_non_memory: true,
    disclaimer:
      mode === 'demo'
        ? '按需生成的第六类派生综合分析，非正式长期记忆；不写入正式记忆库与演进记录，不自动新增风险或修改任何核验/风险状态。当前为前端预联调版本，未接入真实大模型。'
        : '按需生成的第六类派生综合分析，非正式长期记忆；不写入正式记忆库与演进记录，不自动新增风险或修改任何核验/风险状态。',
    company_theme: companyTheme,
    ...(fallbackHighlightTerms.length > 0 ? { highlight_terms: fallbackHighlightTerms } : {}),
    card_stance: fallbackCardStance,
    overall_stance: overallStance,
    dimensions,
    caution_memories: cautionMemories,
    information_gaps: gapTexts,
    followup_directions: followups,
    source_memories: allSourceMemories,
  };
}
