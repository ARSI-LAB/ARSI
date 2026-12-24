/** Marks managed supplements, including checkpoint recovery without a native session ID. */
export const deliverySupplement = Symbol('Agent delivery supplement');

/** Project-relative tools either accompany a task or require an independent session. */
export const agentToolProject = Symbol('Agent tool project');
