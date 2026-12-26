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

export const connectionError = 'Connection unavailable';
let disconnected = false;
const listeners = new Set<() => void>();
const retries = new Set<() => void>();

export function connectionSnapshot(): boolean {
  return disconnected;
}
export function subscribeConnection(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function setDisconnected(value: boolean): void {
  if (disconnected === value) return;
  disconnected = value;
  listeners.forEach((listener) => listener());
}
export function subscribeRetry(retry: () => void): () => void {
  retries.add(retry);
  return () => {
    retries.delete(retry);
  };
}
export function retryConnection(): void {
  retries.forEach((retry) => retry());
}
