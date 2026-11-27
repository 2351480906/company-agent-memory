import { createHash } from 'node:crypto';

export function indexInputHash(text: string, recipe: string): string {
  return createHash('sha256').update(`company-memory-index-input-v1\0${recipe}\0${text}`, 'utf8').digest('hex');
}

export function normalizeEmbedding(vector: readonly number[], dimensions: number): number[] {
  if (vector.length !== dimensions || !vector.every(Number.isFinite)) throw new Error('Embedding dimensions and values must be finite');
  const norm = Math.hypot(...vector);
  if (!Number.isFinite(norm) || norm === 0) throw new Error('Embedding must not be a zero vector');
  return vector.map(value => value / norm);
}

function validateUnit(vector: readonly number[], dimensions: number): void {
  if (vector.length !== dimensions || !vector.every(Number.isFinite)) throw new Error('Embedding dimensions and values must be finite');
  const norm = Math.hypot(...vector);
  if (Math.abs(norm - 1) > 1e-3) throw new Error('Embedding must have unit norm');
}

export function encodeEmbedding(vector: readonly number[]): Buffer {
  validateUnit(vector, vector.length);
  const bytes = Buffer.allocUnsafe(vector.length * 4);
  vector.forEach((value, index) => bytes.writeFloatLE(value, index * 4));
  return bytes;
}

export function decodeEmbedding(bytes: Uint8Array, dimensions: number): number[] {
  if (!Number.isInteger(dimensions) || dimensions <= 0 || bytes.byteLength !== dimensions * 4) throw new Error('Embedding BLOB length mismatch');
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const vector = Array.from({ length: dimensions }, (_, index) => buffer.readFloatLE(index * 4));
  validateUnit(vector, dimensions);
  return vector;
}
