export const selectableTotals = Array.from({ length: 19 }, (_, index) => index + 2);
export const defaultRandomTotals = [5, 10] as const;

export const maxRandomTotals = 3;

export function parseRandomTotals(value: unknown) {
  if (!Array.isArray(value) || value.length < 1 || value.length > maxRandomTotals) return;
  if (new Set(value).size !== value.length || !value.every(total => selectableTotals.includes(total))) return;
  return value;
}

export function drawTotal(candidates: readonly number[], random = Math.random) {
  return candidates[Math.floor(random() * candidates.length)];
}
