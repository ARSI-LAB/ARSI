import type { Context } from '@deepseek-ai/cordis';
import { diagnoseIncident } from './service.js';

/** Internal lifecycle service. Only the abnormal-event worker invokes it. */
export const watchdogPlugin = {
  name: 'watchdog.agent',
  apply(context: Context) {
    context.provide('rsiWatchdog', diagnoseIncident);
  },
};

declare module '@deepseek-ai/cordis' {
  interface Context {
    rsiWatchdog: typeof diagnoseIncident;
  }
}
