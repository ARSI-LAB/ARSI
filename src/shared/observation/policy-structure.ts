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

/** Observed execution, independent of the installed Policy or its source tree. */
export interface StrategyCall {
  id: string;
  parent: string | null;
  binding: string;
  status: string;
  startedAt: string | null;
  session: string | null;
  attempt: string | null;
  steps: string[];
  revision: string | null;
  error: string | null;
}
export interface StrategyAttempt {
  id: string;
  session: string;
  name: string;
  status: string;
  revision: string | null;
}
export interface StrategyReview {
  id: string;
  status: string;
  parent: string | null;
  revision: string | null;
  reason: string | null;
  changes: string[];
}

export interface PolicyStructure {
  experimentId: string;
  active: string | null;
  pending: string | null;
  selected: string | null;
  decision: { status: string; reason: string | null } | null;
  completed: number | null;
  progress: {
    name: string;
    current: number;
    total: number | null;
    revision: string | null;
  } | null;
  attempts: StrategyAttempt[];
  calls: StrategyCall[];
  reviews: StrategyReview[];
  notice: string | null;
}
