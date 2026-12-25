// CustomSolver supplies paths during evaluation. A standalone export uses the sibling directory.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = join(import.meta.dirname, '../resources');
const {
  ARSI_NATIVE_CONFIG = join(root, 'native/config.json'),
  ARSI_SKILLS_DIR = join(root, 'skills'),
  ARSI_PLUGINS_DIR = join(root, 'plugins'),
} = process.env;
const { operation } = JSON.parse(readFileSync(ARSI_NATIVE_CONFIG, 'utf8'));
for (const name of ['format', 'product']) {
  const text = readFileSync(join(ARSI_SKILLS_DIR, name, 'SKILL.md'), 'utf8');
  if (!text.includes('Check ' + name))
    throw new Error('Missing or changed Skill: ' + name);
}
const { [operation]: calculate } = await import(
  pathToFileURL(join(ARSI_PLUGINS_DIR, 'arithmetic/index.mjs'))
);
const prompt = readFileSync(0, 'utf8');
const [, a, b] = /(\d+) times (\d+)/i.exec(prompt);
const answer = calculate(Number(a), Number(b));
const choice = [...prompt.matchAll(/([ABCD])\)\s*(\d+)/g)].find(
  (m) => Number(m[2]) === answer,
);
console.log('Answer: ' + (choice?.[1] ?? 'unknown'));
