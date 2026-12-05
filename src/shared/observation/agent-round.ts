export function agentRecordRound(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1)
    throw new Error('Agent record round must be a positive integer');
  return value;
}
