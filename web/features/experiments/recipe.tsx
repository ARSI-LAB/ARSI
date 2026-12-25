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

import React from 'react';
import { parseDetails } from '../../api/observation-client';
import { Feedback } from '../../components/observation-feedback';
import { Card, CardContent, CardHeader } from '../../components/ui/card';
import { RecipeSnapshot } from './recipe-snapshot';
import { useObservation } from './use-observation';

export function Recipe({ id }: { id: string }): React.JSX.Element {
  const result = useObservation(
    `/${encodeURIComponent(id)}/details`,
    parseDetails,
  );
  return (
    <Card>
      <CardHeader>
        <h2>Recipe</h2>
      </CardHeader>
      <CardContent>
        <Feedback {...result} />
        {result.data ? (
          <RecipeSnapshot value={result.data.configuration} />
        ) : null}
      </CardContent>
    </Card>
  );
}
