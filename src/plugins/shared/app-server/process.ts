import type {
  AgentProcessLauncher,
  AgentLineHandler,
} from '../../../contracts/index.js';

export async function runAppServerProcess(
  command: { executable: string; args: string[] },
  backend: string,
  input: string,
  onLine: AgentLineHandler,
  launch: AgentProcessLauncher,
  configOverrides: string[],
  options: string[],
): Promise<void> {
  const env = { ...process.env };
  if (backend === 'agent.codex' && process.platform === 'win32') {
    // A standalone process cannot use the Desktop app's package identity.
    for (const name of Object.keys(env)) {
      if (name.toUpperCase() === 'CODEX_WINDOWS_REGISTERED_CORE')
        delete env[name];
    }
  }
  await launch(
    {
      executable: command.executable,
      args: [
        ...command.args,
        ...configOverrides.flatMap((value) => ['-c', value]),
        'app-server',
        ...(backend === 'agent.trae' ? ['--stdio'] : []),
        ...options,
      ],
      env,
      input,
      interactive: true,
    },
    onLine,
  );
}
