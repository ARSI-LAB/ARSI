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

import { Command, Option } from 'commander';
import type {
  Destination as HomeOptions,
  DeliveryOptions,
} from '../../runtime/manager/apply-harness.js';
import type { Runtime } from '../../runtime/context.js';

export function registerNativeDelivery(
  program: Command,
  run: (
    command: Command,
    execute: (runtime: Runtime) => unknown,
  ) => Promise<void>,
  standalone: (command: Command, execute: () => unknown) => Promise<void>,
) {
  function native(signature: string, description: string) {
    return installationOptions(
      program.command(signature).description(description),
    ).option('--solver <name>', 'Installed Solver');
  }
  native(
    'apply-harness <experiment-id>',
    'Preview the winner against current native files',
  )
    .option('--candidate <ref>', 'Use another registered candidate')
    .option('--only <ids...>', 'Apply only these resource IDs')
    .option('--allow-removal <ids...>', 'Permit removal of named resources')
    .option('--confirm', 'Write the plan if there are no conflicts')
    .action(
      (id: string, options: HomeOptions & DeliveryOptions, cmd: Command) =>
        run(cmd, async ({ manager }) =>
          (await import('../../runtime/manager/apply-harness.js')).applyHarness(
            manager,
            id,
            options,
            options,
          ),
        ),
    );
  native(
    'rollback-harness <receipt>',
    'Preview the reversal of one native delivery',
  )
    .option('--experiment <id>', 'Reuse the captured installation')
    .option(
      '--confirm',
      'Restore the previous values when unchanged since delivery',
    )
    .action(
      (
        receipt: string,
        options: HomeOptions & DeliveryOptions & { experiment?: string },
        cmd: Command,
      ) => {
        const rollback = async (manager?: Runtime['manager']) => {
          const { rollbackHarness } = await import(
            '../../runtime/manager/apply-harness.js'
          );
          return rollbackHarness(
            receipt,
            options,
            options.confirm === true,
            manager && options.experiment
              ? { manager, id: options.experiment }
              : undefined,
          );
        };
        return options.experiment
          ? run(cmd, ({ manager }) => rollback(manager))
          : standalone(cmd, () => rollback());
      },
    );
}

export function installationOptions(command: Command) {
  return command
    .option('--home <path>', 'Override the installed resource directory')
    .option(
      '--executable <path>',
      'Trusted executable for native checks and switches',
    )
    .addOption(
      new Option('--scope <name>', 'Installation layer').choices([
        'user',
        'project',
      ]),
    );
}
