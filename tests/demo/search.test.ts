import { describe, expect, it } from 'vitest';
import { coreTopics, memories, searchDemo, sourceFor } from '../../web/src/demo-data.js';

describe('synthetic presentation data', () => {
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
