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

import {
  boardContract,
  type BoardInput,
  type BoardOutput,
  type OperationDefinition,
} from '../../contracts/index.js';
import { configSchema } from './schema.js';
import { createBoard } from './service.js';

export const boardDefinition: OperationDefinition<BoardInput, BoardOutput> = {
  id: 'board.shared',
  description: 'Exchange short notes within an experiment and evidence view.',
  contract: boardContract,
  configSchema,
  create: createBoard,
};
