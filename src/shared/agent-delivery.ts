/** Marks managed supplements, including checkpoint recovery without a native session ID. */
export const deliverySupplement = Symbol('Agent delivery supplement');

/** Project-relative tools either accompany a task or require an independent session. */
export const agentToolProject = Symbol('Agent tool project');

/** Only callers that declare a terminal delivery can recover before the backend returns text. */
export const terminalAgentTool = Symbol('Terminal Agent tool');

const supplementCeiling = 3;

export function agentSupplementLimit(
  value: unknown = supplementCeiling,
): number {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > supplementCeiling
  )
    throw new Error(
      `maxSupplements must be an integer from 0 to ${supplementCeiling}.`,
    );
  return value;
}

/** Explicit host access for one dangerous Watchdog diagnosis. */
export const hostAgentAccess = Symbol('Watchdog host access');
