import type {
  ArtifactStore,
  FactStore,
  WorkspaceService,
  RuntimeContext,
} from '../contracts/index.js';
import { Registry } from './registry/index.js';
import { Manager } from './manager/index.js';
import { registerBuiltins } from './builtins.js';
import {
  homePluginDirectories,
  loadPluginDirectories,
} from './loaders/plugins.js';
export interface Runtime {
  context: RuntimeContext;
  manager: Manager;
  registry: Registry;
  dispose(): Promise<void>;
}
export interface RuntimeOptions {
  /** Extension home, default ~/.arsi. Set false for an isolated embedded host. */
  homeDirectory?: string | false;
  /** Explicit extension directories with index.mjs exporting register(registry). Paths are relative to process.cwd(). */
  pluginDirectories?: readonly string[];
  context?: RuntimeContext;
  rootDirectory?: string;
  directory?: string;
  registry?: Registry;
  artifacts?: ArtifactStore;
  facts?: FactStore;
  workspaces?: WorkspaceService;
}
/** Embedders register additional definitions through the same Cordis registry, never a second config format. */
export async function createRuntime(
  options: RuntimeOptions = {},
): Promise<Runtime> {
  const registry = options.registry ?? new Registry();
  try {
    await registerBuiltins(registry);
    await loadPluginDirectories(registry, [
      ...(options.homeDirectory === false
        ? []
        : await homePluginDirectories(options.homeDirectory)),
      ...(options.pluginDirectories ?? []),
    ]);
  } catch (error) {
    await registry.dispose();
    throw error;
  }
  // A worker can recreate file-backed extensions, but not services injected by an embedder.
  const embedded =
    options.registry ||
    options.context ||
    options.facts ||
    options.artifacts ||
    options.workspaces;
  const unchanged = embedded ? undefined : registry.captureRegistrationState();
  const host = {
    pluginDirectories: options.pluginDirectories,
    homeDirectory: options.homeDirectory,
  };
  const manager = new Manager({
    ...options,
    registry,
    get watchdogHost() {
      return unchanged?.() ? host : undefined;
    },
  });
  registry.context.provide('rsiManager', manager);
  registry.context.provide('rsiArtifacts', manager.artifacts);
  return {
    context: manager.context,
    manager,
    registry,
    async dispose() {
      await manager.dispose();
      await registry.dispose();
    },
  };
}
