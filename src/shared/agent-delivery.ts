/** Marks managed supplements, including checkpoint recovery without a native session ID. */
export const deliverySupplement = Symbol('Agent delivery supplement');

/** A trusted caller requests edits in this invocation's private working copy. */
export const writableAgentProject = Symbol('Writable Agent project');
