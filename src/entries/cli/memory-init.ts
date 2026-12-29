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

import { Option, type Command } from 'commander';
import type { Runtime } from '../../runtime/context.js';
import { ExperienceLibrary } from '../../runtime/storage/experience-library.js';

const presets = {
  harness: [
    'Task Understanding',
    'Planning & Execution',
    'Context Management',
    'Verification & Delivery',
    'Agent Collaboration',
    'Troubleshooting & Recovery',
  ],
  infra: [
    'Model & Algorithm',
    'Operator & Kernel',
    'Memory & Data Movement',
    'Runtime & Scheduling',
    'Evaluation & Debugging',
    'Troubleshooting & Recovery',
  ],
};

export function registerMemoryInit(
  memory: Command,
  runJson: (
    command: Command,
    execute: (runtime: Runtime) => unknown,
  ) => Promise<void>,
): void {
  memory
    .command('init')
    .description(
      'Set initial Global Memory categories in a new project library',
    )
    .addOption(
      new Option('--preset <name>', 'Start with a category list').choices(
        Object.keys(presets),
      ),
    )
    .option(
      '--category <name>',
      'Add a category (repeatable)',
      (name: string, names: string[] = []) => [...names, name.trim()],
    )
    .option('--library <name>', 'Select the local library')
    .action(
      (
        options: {
          preset?: keyof typeof presets;
          category?: string[];
          library?: string;
        },
        command: Command,
      ) =>
        runJson(command, ({ manager }) => {
          const categories = [
            ...(options.preset ? presets[options.preset] : []),
            ...(options.category ?? []),
          ];
          if (!categories.length)
            throw new Error('Specify --preset or at least one --category');
          const library = new ExperienceLibrary(
            manager.directory,
            options.library,
          );
          const created = library.initialize(categories);
          const version = library.head().version;
          return {
            library: library.name,
            status: created ? 'initialized' : 'unchanged',
            version,
            categories: library.snapshot(version).categories,
          };
        }),
    );
}
