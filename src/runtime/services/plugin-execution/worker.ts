import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type {
  OperationDefinition,
  Operation,
  JsonValue,
} from '../../../contracts/index.js';
import { object, string, json } from '../../../shared/json.js';
import { Peer } from './ipc.js';
import { callbacks, workerContext } from './proxy.js';

let resources: Record<string, string> = {};
let definition: OperationDefinition;
let operation: Operation | undefined;
let binding: string, experimentId: string;
let tests: (() => Promise<{ default: unknown }>)[];
const peer: Peer = new Peer(
  (message) => process.send?.(message),
  async (method, data, signal): Promise<JsonValue> => {
    const request = object(data);
    if (method === 'open') {
      const loaded = await import(
        pathToFileURL(resolve('dist/plugin.mjs')).href
      );
      definition = loaded.definition;
      tests = loaded.tests;
      if (!definition || typeof definition.create !== 'function')
        throw new Error('Missing OperationDefinition');
      resources = Object.fromEntries(
        Object.entries(object(request.resources)).map(([key, value]) => [
          key,
          typeof value === 'string' ? value : string(value),
        ]),
      );
      binding = string(request.binding);
      experimentId = string(request.experimentId);
      const { id, contract, configSchema, capabilities, concurrency } =
        definition;
      const result = {
        id,
        contract,
        configSchema,
        capabilities,
        ...(concurrency ? { concurrency } : {}),
      };
      json(result);
      return result;
    }
    if (method === 'use') {
      await callbacks.deliver(request);
      return null;
    }
    const context = workerContext(
      peer,
      binding,
      experimentId,
      string(request.id),
      signal,
      method === 'execute' ? string(request.session) : 'startup',
    ).extend({ pluginResources: Object.freeze(resources) });
    switch (method) {
      case 'create':
        operation = await definition.create(object(request.config), context);
        if (
          !operation ||
          typeof operation.execute !== 'function' ||
          typeof operation.dispose !== 'function'
        )
          throw new Error('Invalid plugin operation');
        return null;
      case 'execute':
        return operation!.execute(request.input, context);
      case 'test':
        for (const load of tests) {
          const test = (await load()).default;
          if (typeof test !== 'function')
            throw new Error('Test requires a default function');
          await test(operation, context);
        }
        return null;
      case 'dispose':
        await operation?.dispose();
        operation = undefined;
        return null;
      default:
        throw new Error('Invalid worker request');
    }
  },
);
process.on('message', (message) => {
  void peer.receive(message).catch(() => process.disconnect());
});
process.on('disconnect', () => peer.close(new Error('Host disconnected')));
