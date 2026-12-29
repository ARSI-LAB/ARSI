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

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { DoctorContext, DoctorRule } from '../../contracts/index.js';
import { object, string } from '../../shared/json.js';
import { projectMarker } from '../shared/agent-editing/project.js';
import { probeCodexWorkspace } from '../shared/app-server/session.js';
import { codexEnvironment } from './home.js';
import { nativeDiagnostics } from '../shared/native-agent/diagnostics.js';
import { executablePath } from '../shared/doctor/executable.js';
import { runCommand } from '../shared/doctor/process.js';
import { resolveNativeOptions } from '../shared/native-agent/options.js';
import { codexCommand } from './executable.js';
import { configSchema, type AgentCodexConfig } from './schema.js';

/** Read only visible model IDs. Never forward native diagnostics or prompt text. */
export async function codexModelIds(
  executable: string,
  signal: AbortSignal,
): Promise<string[]> {
  const command = codexCommand(executable);
  const env = await codexEnvironment();
  const probe = AbortSignal.any([signal, AbortSignal.timeout(15000)]);
  const read = async (...args: string[]): Promise<string> => {
    try {
      return (
        await runCommand(command.executable, [...command.args, ...args], {
          signal: probe,
          env,
          // The catalog also embeds the full instructions for every model.
          maxOutputBytes: 8 * 1024 * 1024,
        })
      ).stdout;
    } catch {
      signal.throwIfAborted();
      throw new Error(
        probe.aborted
          ? 'Codex model discovery timed out'
          : 'Cannot read the Codex catalog. Check codex debug models and your Codex configuration.',
      );
    }
  };
  // Older CLIs can treat an unknown subcommand as a prompt.
  if (
    !/^\s+debug\s+/m.test(await read('--help')) ||
    !/^\s+models\s+/m.test(await read('debug', '--help'))
  )
    throw new Error('This Codex CLI does not advertise codex debug models');
  const stdout = await read('debug', 'models');
  try {
    const { models } = object(JSON.parse(stdout));
    if (!Array.isArray(models)) throw new Error();
    const ids = new Set<string>();
    for (const entry of models) {
      const { slug, visibility } = object(entry);
      if (visibility !== undefined && visibility !== 'list') continue;
      if (
        typeof slug !== 'string' ||
        !slug.trim() ||
        /[\x00-\x1f\x7f]/.test(slug)
      )
        throw new Error();
      ids.add(slug);
    }
    return [...ids];
  } catch {
    throw new Error('Invalid Codex model catalog');
  }
}

interface CodexDiagnostics {
  env: NodeJS.ProcessEnv;
  executable: string;
  args: string[];
  supportsDoctor: boolean;
  supportsNetworkOnly: boolean;
}

export function checkCodexAgent(
  context: DoctorContext<AgentCodexConfig>,
): DoctorRule[] {
  let command: CodexDiagnostics | undefined;
  let options: string[] | undefined;
  let diagnosticValues: string[] = [];
  let diagnosis: Awaited<ReturnType<typeof runCodexDiagnostics>> | undefined;
  const isExecutableAvailable = async (
    signal: AbortSignal,
  ): Promise<boolean> => {
    command = await inspectCodexExecutable(context, signal);
    return true;
  };
  const isDoctorHealthy = async (signal: AbortSignal): Promise<boolean> => {
    if (!command || options === undefined) return false;
    diagnosis = await runCodexDiagnostics(context, command, options, signal);
    return true;
  };

  const needsEdits = Object.values(context.recipe.bindings).some(
    ({ pluginId, config }) => {
      if (!pluginId.startsWith('proposer.') || config.delivery === 'skill')
        return false;
      // Only the built-in proposer has an implicit default Agent binding.
      const agent =
        config.agentRef ??
        (pluginId === 'proposer.agent' ? 'agent.default' : undefined);
      return agent === context.binding.name;
    },
  );
  const workspaceRule: DoctorRule = {
    id: 'edit-workspace',
    reason:
      'Codex must run a non-interactive sandboxed shell and read and write the temporary workspace.',
    async check(signal) {
      if (!command || !options) return false;
      const directory = await mkdtemp(join(context.directory, 'codex-edit-'));
      try {
        await writeFile(join(directory, projectMarker), '', { flag: 'wx' });
        const runtime = context.runtime.extend({
          signal,
          agentProject: directory,
        });
        await probeCodexWorkspace({
          command,
          options,
          directory,
          context: runtime,
          signal,
          ...nativeDiagnostics(runtime, diagnosticValues),
        });
        return true;
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    },
  };

  return [
    {
      id: 'executable',
      check: isExecutableAvailable,
      reason:
        'The proposal-side Codex executable could not provide CLI help; check agent.codex.executable and the Codex installation.',
    },
    {
      id: 'options',
      check(signal) {
        signal.throwIfAborted();
        const resolved = resolveNativeOptions(
          context.binding.config.options,
          configSchema.properties.options,
          `${context.binding.name}.config.options`,
        );
        options = resolved.args;
        diagnosticValues = resolved.diagnosticValues;
        return true;
      },
      reason: 'Correct the Codex CLI options and their environment references.',
    },
    ...(needsEdits ? [workspaceRule] : []),
    {
      id: 'doctor',
      get check() {
        return command?.supportsDoctor ? isDoctorHealthy : undefined;
      },
      get reason() {
        return command?.supportsDoctor
          ? 'Proposal-side Codex doctor could not complete its native health checks.'
          : 'The configured Codex CLI does not advertise doctor with JSON output; install a version that supports it.';
      },
      get details() {
        return command?.supportsDoctor
          ? {
              modelList: 'unchecked',
              providerReachability: 'unchecked',
              ...diagnosis?.details,
              ...(diagnosis ? { observation: diagnosis.reason } : {}),
            }
          : undefined;
      },
    },
    {
      id: 'model-access',
      get reason() {
        return command?.supportsDoctor
          ? 'Codex doctor does not establish that a valid model list contains the configured model; proposal-side model availability remains unchecked.'
          : 'Proposal-side model access was not checked because this Codex CLI does not support a machine-readable doctor report.';
      },
    },
  ];
}

async function inspectCodexExecutable(
  context: DoctorContext,
  signal: AbortSignal,
): Promise<CodexDiagnostics> {
  const configured =
    context.binding.config.executable === undefined
      ? 'codex'
      : string(context.binding.config.executable);
  const command = codexCommand(configured);
  const executable = await executablePath(
    command.executable,
    context.runtime.rootDirectory,
  );
  const env = await codexEnvironment();
  const launch = { executable, args: command.args, env };
  try {
    const help = await runCommand(executable, [...command.args, '--help'], {
      signal,
      env,
      cwd: context.runtime.rootDirectory,
    });
    // Older CLIs can interpret an unknown subcommand as a prompt.
    if (!/^\s{2,}doctor\s+\S/m.test(help.stdout))
      return { ...launch, supportsDoctor: false, supportsNetworkOnly: false };
    const doctorHelp = await runCommand(
      executable,
      [...command.args, 'doctor', '--help'],
      { signal, env, cwd: context.runtime.rootDirectory },
    );
    return {
      ...launch,
      supportsDoctor: /(?:^|\s)--json(?:\s|$)/m.test(doctorHelp.stdout),
      supportsNetworkOnly: /(?:^|\s)--network-only(?:\s|$)/m.test(
        doctorHelp.stdout,
      ),
    };
  } catch {
    throw new Error(
      'The proposal-side Codex executable could not provide CLI help; check agent.codex.executable and the Codex installation.',
    );
  }
}

async function runCodexDiagnostics(
  context: DoctorContext<AgentCodexConfig>,
  command: CodexDiagnostics,
  options: readonly string[],
  signal: AbortSignal,
): Promise<{
  reason: string;
  details: { modelList: string; providerReachability: string };
}> {
  const overrides = [
    '-c',
    `project_root_markers=[${JSON.stringify(projectMarker)}]`,
  ];
  // Runtime-only options may be invalid for the diagnostic subcommand.
  for (let index = 0; index < options.length; index++) {
    const arg = options[index]!;
    if (arg === '-c' || arg === '--config') {
      const value = options[++index];
      if (value !== undefined) overrides.push(arg, value);
    } else if (arg.startsWith('-c') || arg.startsWith('--config=')) {
      overrides.push(arg);
    }
  }
  const reason =
    'Proposal-side Codex doctor completed its native health checks without establishing model-list availability.';
  const details = { modelList: 'unchecked', providerReachability: 'unchecked' };
  let stdout: string;
  const directory = await mkdtemp(join(context.directory, 'codex-doctor-'));
  try {
    await writeFile(join(directory, projectMarker), '', { flag: 'wx' });
    ({ stdout } = await runCommand(
      command.executable,
      [
        ...command.args,
        ...overrides,
        'doctor',
        '--json',
        ...(command.supportsNetworkOnly ? ['--network-only'] : []),
      ],
      { signal, env: command.env, cwd: directory },
    ));
  } catch {
    throw new Error(
      signal.aborted
        ? 'Proposal-side Codex doctor timed out or was cancelled; check the model-service address and proposal environment network.'
        : 'Proposal-side Codex doctor could not complete. Check the login and configuration in the ARSI Codex home (ARSI_CODEX_HOME, default ~/.arsi/codex) and the proposal network.',
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
  let report: ReturnType<typeof object>;
  try {
    report = object(JSON.parse(stdout));
    if (
      report.schemaVersion !== 1 ||
      !['ok', 'warning', 'error'].includes(string(report.overallStatus))
    )
      throw new Error('Unsupported native doctor report');
    const checks = object(report.checks);
    if (Object.keys(checks).length === 0)
      throw new Error('Empty native doctor report');
    for (const check of Object.values(checks)) {
      const status = string(object(check).status);
      if (!['ok', 'warning', 'error', 'skipped'].includes(status))
        throw new Error('Unknown native doctor status');
    }
  } catch {
    throw new Error(
      'Proposal-side Codex doctor returned an invalid or unsupported JSON report; check the configured Codex CLI version.',
    );
  }
  const checks = object(report.checks);
  if (
    report.overallStatus === 'error' ||
    Object.values(checks).some((check) => object(check).status === 'error')
  )
    throw new Error(
      'Proposal-side Codex doctor reported a health or model-service failure. Check the login and configuration in the ARSI Codex home (ARSI_CODEX_HOME, default ~/.arsi/codex) and the proposal network.',
    );
  const reachability = checks['network.provider_reachability'];
  if (reachability && object(reachability).status === 'ok') {
    return {
      reason:
        'Proposal-side Codex doctor reached the configured model service without establishing model-list availability.',
      details: { ...details, providerReachability: 'passed' },
    };
  }
  return { reason, details };
}
