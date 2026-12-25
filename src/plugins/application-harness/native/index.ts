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

export {
  inspectNativeHome,
  captureNativeHome,
  type NativeHomeTarget,
} from './inventory.js';
export { applyNativeHome, rollbackNativeHome } from './delivery.js';
export {
  inspectCodexHome,
  captureCodexHome,
  type CodexHomeSelection,
} from './codex/inventory.js';
export type { CodexHomeTarget } from './codex/config.js';
export { applyCodexHome, rollbackCodexHome } from './codex/delivery.js';

export { discover, defaultHome, getInstallation } from './discovery.js';
