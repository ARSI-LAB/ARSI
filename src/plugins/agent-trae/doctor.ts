import type { DoctorContext, DoctorRule } from '../../contracts/index.js';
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
  let options: string[] = [];
  let authenticated = false;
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
        'Install TRAE CLI 2.0 with app-server support and check the executable path.',
    },
    {
      id: 'options',
      check(signal) {
        signal.throwIfAborted();
        const { args } = resolveNativeOptions(
          context.binding.config.options,
          configSchema.properties.options,
          `${context.binding.name}.config.options`,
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
        return true;
      },
      reason: 'Correct the TRAE CLI options and their environment references.',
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
          if (
            report.product !== 'TRAE CLI' ||
            object(report.config).load_error !== null
          )
            return false;
          const auth = object(report.auth);
          authenticated =
            auth.status === 'logged_in' &&
            (auth.trae_token_expired !== true ||
              auth.trae_token_refreshable === true);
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
      check: () => authenticated,
      reason:
        'Sign in directly to TRAE CLI and check traecli login status in the same environment.',
    },
    {
      id: 'model-access',
      reason:
        'Local diagnostics do not verify model access or task tools. For personal accounts use traecli --enable personal_user_login login --personal. App login may block external tools.',
    },
  ];
}
