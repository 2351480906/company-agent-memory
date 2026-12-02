/**
 * Pure, temporally isolated 6th-category Company Synthesis builder.
 * Every output field (overall_stance, card_stance, dimensions, caution_memories,
 * followup_directions, source_memories) is strictly derived from the as_of-filtered
 * active memory snapshots — zero hardcoded future facts or cross-cutoff leakage.
 */

import type {
  CompanyProfileView,
  CompanySynthesisView,
  MemorySnapshotView,
  SynthesisCitationRef,
  SynthesisDimensionView,
} from './memory-client.js';
import {
  CATEGORY_MAP,
  isActiveRisk,
  RISK_LABELS,
  TOPIC_MAP,
  TRACKING_LABELS,
  VERIFICATION_LABELS,
} from './taxonomy.js';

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
}): CompanySynthesisView {
  const { profile, asOf, queryText, generatedAt, mode } = params;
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

  const p0Gaps = profile.information_gaps.filter((g) => g.is_core_p0);
  const otherGaps = profile.information_gaps.filter((g) => !g.is_core_p0).slice(0, 6);
  const gapTexts = [
    ...p0Gaps.map((g) => `[核心 P0 缺口] ${CATEGORY_MAP[g.category].shortLabel} · ${g.label}：暂无足够资料`),
    ...otherGaps.map((g) => `[待补充主题] ${CATEGORY_MAP[g.category].shortLabel} · ${g.label}`),
  ];

  // Build overall_stance purely from as_of-visible snapshots
  const stanceSegments: string[] = [];
  const baseLead = [...profileSnaps.slice(0, 1), ...finSnaps.slice(0, 1)].map(snapSummary);
  if (baseLead.length > 0) {
    stanceSegments.push(baseLead.join('，'));
  } else {
    stanceSegments.push(`${profile.company.name}在当前截止时点下的基础画像与财务记忆有限`);
  }

  const eventHighlights = eventSnaps
    .filter((s) => s.verification_status === 'verified')
    .slice(0, 1)
    .map(snapSummary);
  if (eventHighlights.length > 0) {
    stanceSegments.push(`重大事项方面：${eventHighlights[0]}`);
  }

  const alertClauses: string[] = [];
  for (const s of disputedSnaps.slice(0, 2)) {
    alertClauses.push(`${TOPIC_MAP[s.topic_key]?.label ?? s.topic_key}存在争议（${snapSummary(s)}）`);
  }
  for (const s of nonRiskTrackSnaps.slice(0, 1)) {
    alertClauses.push(`${snapSummary(s)}（${TRACKING_LABELS[s.tracking_status ?? 'unknown']}）`);
  }
  for (const s of activeRiskSnaps.slice(0, 2)) {
    alertClauses.push(`风险跟踪：${snapSummary(s)}`);
  }
  for (const s of unclassifiedRiskSnaps.slice(0, 2)) {
    alertClauses.push(`风险状态待补充：${snapSummary(s)}`);
  }
  for (const s of unverifiedOrPendingSnaps
    .filter((item) => item.memory_type !== 'risk')
    .slice(0, 2)) {
    const summaryText = snapSummary(s);
    const verLabel = VERIFICATION_LABELS[s.verification_status];
    alertClauses.push(summaryText.includes(verLabel) ? summaryText : `${summaryText}（${verLabel}）`);
  }

  if (alertClauses.length > 0) {
    stanceSegments.push(`当前重点关注：${alertClauses.join('；')}`);
  } else if (closedRiskSnaps.length > 0) {
    stanceSegments.push(`历史风险线索已闭环（${snapSummary(closedRiskSnaps[0]!)}），暂未发现未决争议或活跃风险`);
  } else {
    stanceSegments.push('当前截止时点无未决争议或活跃风险跟踪');
  }

  if (p0Gaps.length > 0) {
    const gapNames = p0Gaps
      .slice(0, 3)
      .map((g) => g.label)
      .join('、');
    stanceSegments.push(`核心信息缺口仍涉及${gapNames}等 ${p0Gaps.length} 项`);
  }

  const overallStance = `${stanceSegments.join('；')}。`;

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
    cardParts.push(`${snapSummary(unverifiedOrPendingSnaps[0])}（待核实）`);
  } else if (closedRiskSnaps[0]) {
    cardParts.push('历史合规线索复测闭环');
  } else if (profileSnaps[1]) {
    cardParts.push(snapSummary(profileSnaps[1]));
  }
  const cardStance =
    cardParts.length > 0
      ? clampSentence(cardParts.join('；'), 44)
      : '当前截止时点已沉淀基础档案，核心财务与跟踪记忆待补充。';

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
    card_stance: cardStance,
    overall_stance: overallStance,
    dimensions,
    caution_memories: cautionMemories,
    information_gaps: gapTexts,
    followup_directions: followups,
    source_memories: allSourceMemories,
  };
}
