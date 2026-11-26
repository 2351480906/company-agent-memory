import { createHash } from 'node:crypto';
import { parseDocument, stringify } from 'yaml';
import { memoryHitSchema, memoryMetadataSchema, type MemoryMetadata } from '../domain/contracts.js';

function validate(metadata: unknown, body: string) {
  return memoryHitSchema.parse({ metadata, body, match_reason: [] });
}

/** Codec only: official publication is exclusively the future Storage writer's job. */
export function serializeMemoryMarkdown(metadata: MemoryMetadata, body: string): string {
  const valid = validate(metadata, body);
  return `---\n${stringify(valid.metadata, { schema: 'core', aliasDuplicateObjects: false, lineWidth: 0 })}---\n${body}`;
}

export function parseMemoryMarkdown(text: string) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text);
  if (!match) throw new Error('Memory requires YAML frontmatter and a closing delimiter');
  const document = parseDocument(match[1]!, { schema: 'core', uniqueKeys: true, strict: true });
  if (document.errors.length || document.warnings.length) throw new Error('Invalid or unsupported YAML frontmatter');
  const metadata = memoryMetadataSchema.parse(document.toJS({ maxAliasCount: 0 }));
  const body = text.slice(match[0].length);
  validate(metadata, body);
  return { metadata, body, content_hash: createHash('sha256').update(text, 'utf8').digest('hex') };
}
