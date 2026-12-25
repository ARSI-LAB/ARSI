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

import { useSyncExternalStore } from 'react';
import {
  parseRoute,
  route,
  type RouteState,
  type RouteSelection,
} from './routing';
function subscribe(listener: () => void): () => void {
  window.addEventListener('hashchange', listener);
  return () => window.removeEventListener('hashchange', listener);
}
function snapshot(): string {
  return window.location.hash;
}
/** The URL owns browser-only navigation state, independently of Runtime and query data. */
export function useRoute(): RouteState {
  return parseRoute(useSyncExternalStore(subscribe, snapshot));
}
export function replaceRouteSelection(patch: Partial<RouteSelection>): void {
  const { id, view, candidate, artifact, ...selection } = parseRoute(
    window.location.hash,
  );
  const next = route(id, view, candidate, artifact, { ...selection, ...patch });
  window.history.replaceState(window.history.state, '', next);
  window.dispatchEvent(new Event('hashchange'));
}
