import { copyFile } from 'node:fs/promises';

await copyFile('context.mjs', 'built-context.mjs');
