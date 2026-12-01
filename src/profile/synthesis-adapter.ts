/**
 * 第六类企业综合观察校验与 Markdown 渲染适配层。
 * 职责：严格解析 LLM 原始 JSON、按白名单精确核验 cited_memory_refs 四元组
 * （memory_id, version, memory_category, topic_key）、确定性渲染可读综合观察正文，
 * 并转换为符合冻结 1.3.0 companySynthesisResultSchema 的数据结构。
 */
import type { MemoryHit } from '../domain/memory.js';
import {
  demoteBodyMarkdownHeadings,
  sanitizeHeadingText,
  sanitizeSingleLineMarkdown,
} from './profile-renderer.js';
import {
  rawSynthesisResultSchema,
  type RawSynthesisResult,
} from './synthesis-raw-schema.js';
import { buildSynthesisCitationEntries } from './synthesis-citations.js';

export interface AdaptedSynthesis {
  body: string;
  source_memories: Array<{ memory_id: string; version: number }>;
  information_gaps: string[];
  structured: RawSynthesisResult;
}

export class SynthesisValidationError extends Error {
  readonly sanitizedFeedback: string;

  constructor(message: string, sanitizedFeedback?: string) {
    super(message);
    this.name = 'SynthesisValidationError';
    this.sanitizedFeedback =
      sanitizedFeedback ??
      'Output violated the synthesis JSON schema or cited an unauthorized memory reference.';
  }
}

export function stripSynthesisJsonFence(text: string): string {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i.exec(trimmed);
  return fenced?.[1] !== undefined ? fenced[1].trim() : trimmed;
}

function summarizeIssueFields(issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey> }>): string {
  const fields = [...new Set(issues.map((i) => i.path.map(String).join('.') || '<root>'))];
  return fields.slice(0, 6).join(', ');
}

function renderSynthesisMarkdown(params: {
  companyId: string;
  asOf: string | null;
  structured: RawSynthesisResult;
  mergedGaps: readonly string[];
  hitByKey: ReadonlyMap<string, MemoryHit>;
  sourceMemories: ReadonlyArray<{ memory_id: string; version: number }>;
  citationLabels: ReadonlyMap<string, string>;
}): string {
  const { structured, mergedGaps, hitByKey, sourceMemories, citationLabels } = params;
  const lines: string[] = [];

  const renderPassage = (
    passage: { text: string; citation_keys: string[] },
    multiline = false,
  ): string => {
    const scrubbed = passage.text
      .replace(/\b[A-Za-z][A-Za-z0-9_-]*@v[1-9][0-9]*\b/g, '[Memory引用由可信段落绑定生成]')
      .replace(/\bMREF_[1-9][0-9]*\b/g, '[原文引用标记已隔离]');
    const text = multiline
      ? demoteBodyMarkdownHeadings(scrubbed)
      : sanitizeSingleLineMarkdown(scrubbed);
    const labels = passage.citation_keys.map((key) => citationLabels.get(key)!).join('、');
    return labels ? `${text} [依据：${labels}]` : text;
  };

  lines.push(`# 企业综合观察（${params.companyId}）`);
  lines.push('');
  lines.push(`- 观察时间覆盖：${renderPassage(structured.as_of_info)}`);
  lines.push(`- 检索截止时间（as_of）：${params.asOf ?? '当前最新状态'}`);
  lines.push(
    '- 声明：本内容为基于前五类正式记忆按需生成的派生综合观察，非独立权威事实来源，未写入正式记忆库且不修改任何状态。',
  );

  const disputedRefs: string[] = [];
  const unverifiedRefs: string[] = [];
  for (const ref of sourceMemories) {
    const hit = hitByKey.get(`${ref.memory_id}@${ref.version}`);
    if (!hit) continue;
    const label = `${ref.memory_id}@v${ref.version}`;
    if (hit.metadata.verification_status === 'disputed') disputedRefs.push(label);
    else if (hit.metadata.verification_status !== 'verified') unverifiedRefs.push(label);
  }
  if (disputedRefs.length > 0) {
    lines.push(
      `> 【争议与核验警示】本次综合观察引用了存在未决争议（disputed）的记忆：${disputedRefs.join('、')}，相关结论不得视为已裁决事实。`,
    );
  }
  if (unverifiedRefs.length > 0) {
    lines.push(
      `> 【核验限定提示】本次综合观察引用了尚未正式核验的记忆：${unverifiedRefs.join('、')}，请结合原始来源审慎参考。`,
    );
  }

  lines.push('');
  lines.push('## 一、整体态势与核心判断');
  lines.push('');
  lines.push(renderPassage(structured.overall_stance, true));

  lines.push('');
  lines.push('## 二、跨维度关联线索');
  lines.push('');
  if (structured.cross_dimension_clues.length === 0) {
    lines.push('暂无显著跨维度关联线索。');
  } else {
    for (const clue of structured.cross_dimension_clues) {
      lines.push(`- ${renderPassage(clue)}`);
    }
  }

  lines.push('');
  lines.push('## 三、核心亮点与风险争议');
  lines.push('');
  lines.push('### 核心亮点');
  if (structured.highlights_and_risks.highlights.length === 0) {
    lines.push('- 暂无明确亮点记载。');
  } else {
    for (const item of structured.highlights_and_risks.highlights) {
      lines.push(`- ${renderPassage(item)}`);
    }
  }

  lines.push('');
  lines.push('### 需关注的风险与争议');
  if (structured.highlights_and_risks.risks_and_concerns.length === 0) {
    lines.push('- 模型未补充风险分析；已记录事项见本报告的信息缺口与限定说明。');
  } else {
    for (const item of structured.highlights_and_risks.risks_and_concerns) {
      lines.push(`- ${renderPassage(item)}`);
    }
  }

  lines.push('');
  lines.push('## 四、信息缺口');
  lines.push('');
  if (mergedGaps.length === 0) {
    lines.push('- 暂无显著信息缺口。');
  } else {
    for (const gap of mergedGaps) {
      lines.push(`- ${sanitizeSingleLineMarkdown(gap)}`);
    }
  }

  lines.push('');
  lines.push('## 五、后续重点跟进方向');
  lines.push('');
  if (structured.follow_up_focus.length === 0) {
    lines.push('- 暂无额外跟进建议。');
  } else {
    for (const focus of structured.follow_up_focus) {
      lines.push(`- ${renderPassage(focus)}`);
    }
  }

  lines.push('');
  lines.push('## 六、引用正式记忆清单');
  lines.push('');
  for (const ref of sourceMemories) {
    const hit = hitByKey.get(`${ref.memory_id}@${ref.version}`);
    if (hit) {
      const m = hit.metadata;
      const flags: string[] = [`verification=${m.verification_status}`];
      if (m.tracking_status) flags.push(`tracking=${m.tracking_status}`);
      if (m.risk_status) flags.push(`risk=${m.risk_status}`);
      const safeTitle = sanitizeHeadingText(m.title);
      lines.push(
        `- ${m.memory_id}@v${m.version} [${m.memory_category}/${m.topic_key}] ${safeTitle}（${flags.join('，')}）`,
      );
    } else {
      lines.push(`- ${ref.memory_id}@v${ref.version}`);
    }
  }

  return lines.join('\n');
}

export function parseAndAdaptSynthesis(params: {
  rawText: string;
  companyId: string;
  asOf: string | null;
  allowedHits: readonly MemoryHit[];
  extraGaps?: readonly string[];
}): AdaptedSynthesis {
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(stripSynthesisJsonFence(params.rawText));
  } catch (error) {
    throw new SynthesisValidationError(
      `Model output is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
      'Output was not valid JSON. Return a single JSON object containing the exact 7 required synthesis keys.',
    );
  }

  const rawCheck = rawSynthesisResultSchema.safeParse(parsedJson);
  if (!rawCheck.success) {
    const detail = rawCheck.error.issues
      .map((i) => `${i.path.join('.') || '<root>'}: ${i.message}`)
      .join('; ');
    const fields = summarizeIssueFields(rawCheck.error.issues);
    throw new SynthesisValidationError(
      `Synthesis schema violation: ${detail}`,
      `Output violated the synthesis JSON schema on field(s): ${fields}. Do not emit undefined system fields such as company_id.`,
    );
  }

  const citationEntries = buildSynthesisCitationEntries(params.allowedHits);
  const citationByKey = new Map(citationEntries.map((entry) => [entry.citationKey, entry.hit]));
  const hitByKey = new Map(citationEntries.map(({ hit }) => [`${hit.metadata.memory_id}@${hit.metadata.version}`, hit]));
  if (params.asOf) {
    for (const hit of params.allowedHits) {
      if (hit.metadata.updated_at > params.asOf) {
        throw new SynthesisValidationError('Synthesis whitelist contained a Memory published after as_of');
      }
    }
  }

  const passages = [
    rawCheck.data.as_of_info,
    rawCheck.data.overall_stance,
    ...rawCheck.data.cross_dimension_clues,
    ...rawCheck.data.highlights_and_risks.highlights,
    ...rawCheck.data.highlights_and_risks.risks_and_concerns,
    ...rawCheck.data.information_gaps,
    ...rawCheck.data.follow_up_focus,
  ];
  const usedHitKeys = new Set<string>();
  for (const passage of passages) {
    if (/(?:^|[^A-Za-z0-9_-])[A-Za-z0-9][A-Za-z0-9_-]*@v[1-9][0-9]*\b/.test(passage.text)
      || /\bMREF_[1-9][0-9]*\b/.test(passage.text)
      || /\[[Ss][1-9][0-9]*\]/.test(passage.text)) {
      throw new SynthesisValidationError('Synthesis text contains a direct or colliding citation marker');
    }
    for (const citationKey of passage.citation_keys) {
      const hit = citationByKey.get(citationKey);
      if (!hit) {
        throw new SynthesisValidationError(
          `Unknown synthesis citation key: ${citationKey}`,
          'A paragraph used a citation_key outside the trusted whitelist. Copy citation_keys exactly from the whitelist.',
        );
      }
      usedHitKeys.add(`${hit.metadata.memory_id}@${hit.metadata.version}`);
    }
  }

  const seenRefs = new Set<string>();
  for (const cited of rawCheck.data.cited_memory_refs) {
    const key = `${cited.memory_id}@${cited.version}`;
    const matched = hitByKey.get(key);
    if (!matched) {
      throw new SynthesisValidationError(
        `Hallucinated or unauthorized cited_memory_ref: ${key}`,
        'cited_memory_refs contained a memory_id or version not present in the authorized whitelist. Only cite exact memory_id and version pairs from the whitelist.',
      );
    }
    if (
      matched.metadata.memory_category !== cited.memory_category ||
      matched.metadata.topic_key !== cited.topic_key
    ) {
      throw new SynthesisValidationError(
        `Mismatched category/topic for cited_memory_ref: ${key}`,
        'cited_memory_refs had a mismatched memory_category or topic_key. Copy all four fields exactly from the whitelist.',
      );
    }
    if (seenRefs.has(key)) {
      throw new SynthesisValidationError('cited_memory_refs contained a duplicate Memory identity');
    }
    seenRefs.add(key);
  }
  if (seenRefs.size !== usedHitKeys.size || [...seenRefs].some((key) => !usedHitKeys.has(key))) {
    throw new SynthesisValidationError(
      'cited_memory_refs did not exactly match the paragraph citation mapping',
      'cited_memory_refs must contain exactly the Memory identities referenced by paragraph citation_keys.',
    );
  }
  const sourceMemories = rawCheck.data.cited_memory_refs.map((cited) => ({
    memory_id: cited.memory_id,
    version: cited.version,
  }));

  const mergedGaps: string[] = [];
  const seenGaps = new Set<string>();
  const citationLabels = new Map(citationEntries.map(({ citationKey, hit }) => [citationKey, `${hit.metadata.memory_id}@v${hit.metadata.version}`]));
  const modelGaps = rawCheck.data.information_gaps.map((item) => {
    const labels = item.citation_keys.map((key) => citationLabels.get(key)!).join('、');
    return labels ? `${item.text} [依据：${labels}]` : item.text;
  });
  for (const gap of [...modelGaps, ...(params.extraGaps ?? [])]) {
    const trimmed = gap.trim();
    if (trimmed && !seenGaps.has(trimmed)) {
      seenGaps.add(trimmed);
      mergedGaps.push(trimmed);
    }
  }

  const body = renderSynthesisMarkdown({
    companyId: params.companyId,
    asOf: params.asOf,
    structured: rawCheck.data,
    mergedGaps,
    hitByKey,
    sourceMemories,
    citationLabels,
  });

  return {
    body,
    source_memories: sourceMemories,
    information_gaps: mergedGaps,
    structured: rawCheck.data,
  };
}
