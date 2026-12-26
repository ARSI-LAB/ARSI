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

import type {
  DoctorContext,
  DoctorRule,
  JsonValue,
} from '../../contracts/index.js';
import { object } from '../../shared/json.js';
import { projectMarker } from '../shared/agent-editing/project.js';
import {
  isNativeAgentCompatible,
  runNativeAgentCommand,
} from '../shared/doctor/native-agent.js';
import { resolveNativeOptions } from '../shared/native-agent/options.js';
import { configSchema, type AgentTraeConfig } from './schema.js';

export function checkTraeAgent(
  context: DoctorContext<AgentTraeConfig>,
): DoctorRule[] {
  const optionsField = `${context.binding.name}.config.options`;
  let options: string[] = [];
  let authenticated: boolean | undefined;
  return [
    {
      id: 'executable',
      check: (signal) =>
        isNativeAgentCompatible(
          context,
          'traecli',
          ['app-server', '--help'],
          ['--stdio', '--config'],
          signal,
        ),
      reason:
        'Check the TRAE CLI executable path and support for app-server --stdio and --config.',
    },
    {
      id: 'options',
      async check(signal) {
        signal.throwIfAborted();
        const { args } = resolveNativeOptions(
          context.binding.config.options,
          configSchema.properties.options,
          optionsField,
        );
        // Only forward config overrides shared by app-server and doctor.
        options = [];
        for (let i = 0; i < args.length; i++) {
          const flag = args[i]!;
          if (['-c', '--config', '--enable', '--disable'].includes(flag)) {
            const value = args[++i];
            if (!value || value.startsWith('-')) return false;
            options.push(flag, value);
          } else if (/^(?:-c.|--(?:config|enable|disable)=)/.test(flag)) {
            options.push(flag);
          }
        }
        // Let the installed CLI parse app-server-only flags without starting a session.
        if (!args.length) return true;
        try {
          await runNativeAgentCommand(
            context,
            'traecli',
            ['app-server', '--stdio', ...args, '--help'],
            signal,
          );
          return true;
        } catch {
          signal.throwIfAborted();
          return false;
        }
      },
      reason: `Check ${optionsField} and its environment references. Run traecli app-server --help for supported options.`,
    },
    {
      id: 'configuration',
      async check(signal) {
        const stdout = await runNativeAgentCommand(
          context,
          'traecli',
          [
            'doctor',
            '--json',
            '--no-network',
            '-c',
            `project_root_markers=[${JSON.stringify(projectMarker)}]`,
            ...options,
          ],
          signal,
        );
        // Never include native diagnostics, environment or account details in reports.
        try {
          const report = object(JSON.parse(stdout));
          if (object(report.config).load_error !== null) return false;
          authenticated = credentialStatus(report.auth);
          return true;
        } catch {
          return false;
        }
      },
      reason:
        'TRAE CLI could not load its local configuration or return a compatible JSON report.',
    },
    {
      id: 'authentication',
      get check() {
        const result = authenticated;
        return result === undefined ? undefined : () => result;
      },
      get reason() {
        return authenticated === undefined
          ? 'Local TRAE CLI diagnostics cannot confirm credentials for this provider. Verify model access in the same environment.'
          : 'Check the credentials for the configured provider in the environment that runs ARSI.';
      },
    },
    {
      id: 'model-access',
      reason:
        'Local diagnostics do not verify model access or permission to call external tools.',
    },
  ];
}

function credentialStatus(auth: JsonValue | undefined): boolean | undefined {
  if (!auth || typeof auth !== 'object' || Array.isArray(auth))
    return undefined;
  if (auth.error != null) return false;
  switch (auth.status) {
    case 'logged_in':
      return (
        auth.trae_token_expired !== true || auth.trae_token_refreshable === true
      );
    case 'env_key_configured':
      return true;
    case 'not_logged_in':
    case 'logged_out':
      // A provider using its own HTTP headers can work without an auth.json login.
      return auth.required_provider === 'auth_json' ? undefined : false;
    case 'env_key_missing':
      return false;
    default:
      return undefined;
  }
}
