import { AsyncLocalStorage } from 'node:async_hooks';

// Explicit host consent belongs to this invocation. Never read it from a
// recipe, persisted experiment, candidate, or environment file.
export const dockerAuthConsent = new AsyncLocalStorage<boolean>();
