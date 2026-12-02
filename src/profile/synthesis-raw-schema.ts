/**
 * 第六类企业综合观察 LLM 原始输出 Zod Schema。
 * 严格对齐参考设计结构，禁止模型输出 company_id / generated_at / 正式状态等不可信系统字段。
 */
import { z } from 'zod';
import { idSchema } from '../domain/primitives.js';
import { categoryTopics, memoryCategorySchema } from '../domain/taxonomy.js';

const nonEmptyString = z.string().trim().min(1);
const citationKey = z.string().regex(/^MREF_[1-9][0-9]*$/);

const supportedPassage = z.object({
  text: nonEmptyString,
  citation_keys: z.array(citationKey).min(1),
}).strict();

const optionalSupportPassage = z.object({
  text: nonEmptyString,
  citation_keys: z.array(citationKey),
}).strict();

export const rawCitedMemoryRefSchema = z
  .object({
    memory_id: idSchema,
    version: z.number().int().positive(),
    memory_category: memoryCategorySchema,
    topic_key: nonEmptyString,
  })
  .strict()
  .superRefine((value, ctx) => {
    const allowed: readonly string[] = categoryTopics[value.memory_category];
    if (!allowed.includes(value.topic_key)) {
      ctx.addIssue({
        code: 'custom',
        path: ['topic_key'],
        message: 'topic_key does not belong to memory_category',
      });
    }
  });

export const rawSynthesisResultSchema = z
  .object({
    as_of_info: supportedPassage,
    overall_stance: supportedPassage,
    cross_dimension_clues: z.array(supportedPassage),
    highlights_and_risks: z
      .object({
        highlights: z.array(supportedPassage),
        risks_and_concerns: z.array(supportedPassage),
      })
      .strict(),
    information_gaps: z.array(optionalSupportPassage),
    follow_up_focus: z.array(optionalSupportPassage),
    cited_memory_refs: z.array(rawCitedMemoryRefSchema).min(1),
  })
  .strict();

export type RawCitedMemoryRef = z.infer<typeof rawCitedMemoryRefSchema>;
export type RawSynthesisResult = z.infer<typeof rawSynthesisResultSchema>;
