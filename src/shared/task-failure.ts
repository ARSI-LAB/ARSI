import { AsyncLocalStorage } from 'node:async_hooks';

export type TaskFailure = {
  callId: string;
  bindingId: string;
  unitId: string;
  attemptId?: string;
  status: string;
};

// Deliver synchronous SDK progress to the owning call, independently of logging.
export const taskFailureObserver = new AsyncLocalStorage<
  (failure: TaskFailure) => void
>();
