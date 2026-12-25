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

import { ViewBoundary } from '../components/view-boundary';
import React, { lazy, Suspense } from 'react';
import { Experiment } from '../features/experiments/experiment-detail';
import { Experiments } from '../features/experiments/experiment-list';
import { useRoute } from './use-route';
import { WorkspaceLayout } from './workspace-layout';
const Memory = lazy(() => import('../features/memory/library'));
export function App(): React.JSX.Element {
  const navigation = useRoute();
  const { id, view, candidate, artifact, call, measurement, file, directory } =
    navigation;
  return (
    <WorkspaceLayout
      routeKey={`${id ?? ''}:${view}`}
      isList={!id && view !== 'memory'}
    >
      <ViewBoundary resetKey={`${id ?? ''}:${view}`}>
        {view === 'memory' ? (
          <Suspense fallback={<p role="status">Loading Memory…</p>}>
            <Memory />
          </Suspense>
        ) : id ? (
          <Experiment
            key={id}
            id={id}
            view={view}
            candidate={candidate}
            artifact={artifact}
            call={call}
            measurement={measurement}
            file={file}
            directory={directory}
          />
        ) : (
          <Experiments />
        )}
      </ViewBoundary>
    </WorkspaceLayout>
  );
}
