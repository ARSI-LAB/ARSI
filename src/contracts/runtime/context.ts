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

import type { JsonObject } from '../json.js';

/**
 * Shared runtime scope. Modules add typed capabilities through declaration
 * merging; the owner supplies those capabilities before handing out a scope.
 * Contexts are live process objects and must not be persisted as JSON.
 */
export class RuntimeContext<C extends JsonObject = JsonObject> {
  /**
   * Inherit this scope and shadow only the supplied fields, following Cordis's
   * metadata scope model. Descriptors preserve getters and symbol keys. Values
   * are shared by reference; derive a new value before changing nested state.
   */
  extend<Parent extends object, T extends object>(
    this: Parent,
    properties: T & Partial<RuntimeContext>,
  ): Parent & T {
    const child: Parent & T = Object.create(this);
    Object.defineProperties(
      child,
      Object.getOwnPropertyDescriptors(properties),
    );
    return child;
  }
}
