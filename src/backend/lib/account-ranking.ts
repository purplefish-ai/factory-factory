export interface AccountCandidate {
  id: string;
  pressure: number;
}

export function preferredAccountId(
  candidates: readonly AccountCandidate[],
  reservation: (id: string) => number,
  recency: (id: string) => number
): string | undefined {
  return [...candidates].sort(
    (a, b) =>
      Math.floor(a.pressure / 10) - Math.floor(b.pressure / 10) ||
      reservation(a.id) - reservation(b.id) ||
      recency(a.id) - recency(b.id)
  )[0]?.id;
}
