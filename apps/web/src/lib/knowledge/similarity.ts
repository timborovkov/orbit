/**
 * Convert pgvector cosine distance (`<=>`) to cosine similarity.
 * Cosine distance is defined as `1 - cosine_similarity`, so similarity is
 * `1 - distance`. Values can be negative when vectors point apart.
 */
export function cosineSimilarityFromDistance(distance: number): number {
  if (!Number.isFinite(distance)) {
    throw new Error('Cosine distance must be a finite number');
  }
  return 1 - distance;
}
