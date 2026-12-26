// Copyright 2026 Huawei Technologies Co., Ltd.
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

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
