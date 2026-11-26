import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { metadata, candidate } from '../fixtures/contracts.js';
import { parseMemoryMarkdown, serializeMemoryMarkdown } from '../../src/storage/markdown.js';

describe('Memory Markdown codec', () => {
  it('round trips metadata, dates, whitespace, CRLF body and full-file hash', () => {
    const body = `  \r\n${candidate.body}\r\n\r\n `;
    const text = serializeMemoryMarkdown(metadata, body);
    expect(parseMemoryMarkdown(text)).toEqual({ metadata, body, content_hash: createHash('sha256').update(text, 'utf8').digest('hex') });
    expect(serializeMemoryMarkdown(metadata, body)).toBe(text);
  });
  it('reads CRLF frontmatter without stripping body bytes', () => {
    const text = serializeMemoryMarkdown(metadata, candidate.body);
    const separator = text.indexOf('\n---\n', 4) + 5;
    const crlf = text.slice(0, separator).replaceAll('\n', '\r\n') + candidate.body;
    expect(parseMemoryMarkdown(crlf).body).toBe(candidate.body);
  });
  it.each(['title: first\ntitle: second', 'title: !!js/function "function(){}"', 'title: &a title\nsubject_key: *a', 'title: !custom title', 'title: [broken'])('rejects unsafe or ambiguous YAML %s', yaml => {
    expect(() => parseMemoryMarkdown(`---\n${yaml}\n---\nbody`)).toThrow();
  });
  it('rejects missing frontmatter, bad metadata and invalid source markers', () => {
    expect(() => parseMemoryMarkdown('body')).toThrow();
    expect(() => serializeMemoryMarkdown({ ...metadata, version: 0 }, candidate.body)).toThrow();
    expect(() => serializeMemoryMarkdown(metadata, 'unsupported [S2]')).toThrow();
    expect(() => serializeMemoryMarkdown(metadata, '  ')).toThrow();
  });
});
