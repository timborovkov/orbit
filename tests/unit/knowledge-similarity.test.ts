import { describe, expect, test } from 'bun:test';

import { cosineSimilarityFromDistance } from '../../apps/web/src/lib/knowledge/similarity';

describe('cosineSimilarityFromDistance', () => {
  test('converts pgvector cosine distance to similarity', () => {
    expect(cosineSimilarityFromDistance(0)).toBe(1);
    expect(cosineSimilarityFromDistance(0.25)).toBe(0.75);
    expect(cosineSimilarityFromDistance(1)).toBe(0);
    expect(cosineSimilarityFromDistance(1.2)).toBeCloseTo(-0.2);
  });

  test('rejects non-finite distances', () => {
    expect(() => cosineSimilarityFromDistance(Number.NaN)).toThrow();
    expect(() => cosineSimilarityFromDistance(Number.POSITIVE_INFINITY)).toThrow();
  });
});
