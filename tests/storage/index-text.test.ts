import { describe, expect, it } from 'vitest';
import { domainLexicon, lexicalDescriptor, memoryIndexText, safeMatch, tokenize } from '../../src/storage/index-text.js';
import { decodeEmbedding, encodeEmbedding, indexInputHash, normalizeEmbedding } from '../../src/storage/embeddings.js';

const metadata = {
  memory_id: 'mem_secret', company_id: 'cmp_secret', version: 7,
  title: '主营业务', topic_key: 'main_business',
};

describe('versioned index encoding', () => {
  it('indexes only normalized title, topic label and body', () => {
    const text = memoryIndexText(metadata, '新能源汽车ＡＢＣ\r\n2026。[S1]');
    expect(text).toBe('主营业务\n主营业务\n新能源汽车ABC\n2026。[S1]');
    expect(text).not.toContain('mem_secret');
    expect(text).not.toContain('cmp_secret');
    expect(text).not.toContain('7');
    expect(indexInputHash(text, 'memory-v1')).toMatch(/^[a-f0-9]{64}$/);
    expect(indexInputHash(text, 'memory-v2')).not.toBe(indexInputHash(text, 'memory-v1'));
  });

  it('shares Chinese dictionary tokenization and safely quotes MATCH input', () => {
    const dictionary = [...domainLexicon, '示例机器人股份有限公司'];
    expect(tokenize('示例机器人股份有限公司主营机器人、新能源汽车及AI 2026。', dictionary)).toEqual([
      '示例机器人股份有限公司', '主营', '机器人', '新能源汽车', '及', 'ai', '2026',
    ]);
    expect(tokenize('收到监管问询', dictionary)).toContain('监管问询');
    const match = safeMatch('机器人" OR *', dictionary);
    expect(match).toBe('"机器人" AND "or"');
    expect(() => new Function(`return ${JSON.stringify(match)}`)()).not.toThrow();
  });

  it.each(['Acme Holdings', '示例机器人股份有限公司', 'ABC科技股份有限公司'])(
    'matches company alias %s across body and query casing', (alias) => {
      const dictionary = [...domainLexicon, alias];
      const expected = [alias.toLowerCase()];
      expect(tokenize(alias, dictionary)).toEqual(expected);
      expect(tokenize(alias.toLowerCase(), dictionary)).toEqual(expected);
      expect(tokenize(alias.toUpperCase(), dictionary)).toEqual(expected);
      expect(safeMatch(alias, dictionary)).toBe(safeMatch(alias.toLowerCase(), dictionary));
      expect(lexicalDescriptor([alias])).toEqual(lexicalDescriptor([alias.toLowerCase()]));
    },
  );

  it('changes lexical identity with dictionary content', () => {
    const base = lexicalDescriptor(['甲公司']);
    expect(lexicalDescriptor(['甲公司', '乙公司'])).not.toEqual(base);
    expect(base.icu.length).toBeGreaterThan(0);
    expect(base.recipe).toBe('fts-zh-v2');
  });

  it('normalizes real vectors and rejects malformed or non-unit persisted data', () => {
    expect(Array.from(normalizeEmbedding([3, 4], 2))).toEqual([0.6, 0.8]);
    const encoded = encodeEmbedding([0.6, 0.8]);
    expect(encoded.byteLength).toBe(8);
    expect(Array.from(decodeEmbedding(encoded, 2))[0]).toBeCloseTo(0.6, 6);
    expect(() => normalizeEmbedding([0, 0], 2)).toThrow(/zero/i);
    expect(() => normalizeEmbedding([Number.NaN, 1], 2)).toThrow(/finite/i);
    expect(() => decodeEmbedding(new Uint8Array(4), 2)).toThrow(/length/i);
    expect(() => decodeEmbedding(encodeEmbedding([2, 0]), 2)).toThrow(/unit/i);
  });
});
