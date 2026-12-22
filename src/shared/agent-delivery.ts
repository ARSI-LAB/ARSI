/** Marks managed supplements, including checkpoint recovery without a native session ID. */
export const deliverySupplement = Symbol('Agent delivery supplement');

/** A trusted caller requests edits in this invocation's private working copy. */
export const writableAgentProject = Symbol('Writable Agent project');

/** Internal review sessions should use only the Runtime tools declared for the task. */
export const declaredAgentTools = Symbol('Declared Agent tools');
export function usesDeclaredTools(context: object): boolean {
  return declaredAgentTools in context && context[declaredAgentTools] === true;
}
