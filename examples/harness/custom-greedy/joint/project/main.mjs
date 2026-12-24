import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { selectRequest } from './built-context.mjs';

const skills =
  process.env.ARSI_SKILLS_DIR ??
  join(import.meta.dirname, '../resources/skills');
const skill = await readFile(join(skills, 'calculator/SKILL.md'), 'utf8');
const tool = /^Tool: (sum|multiply)$/m.exec(skill)?.[1];
if (!tool) throw new Error('Missing calculator tool directive');

const tools = { sum: (a, b) => a + b, multiply: (a, b) => a * b };
let prompt = '';
for await (const chunk of process.stdin) prompt += chunk;
const args = selectRequest(prompt);
if (!args) throw new Error('Expected a request in the form X times Y');
const answer = tools[tool](...args);
const options = [...prompt.matchAll(/([ABCD])\)\s*(\d+)/g)];
const choice = options.find((match) => Number(match[2]) === answer);
console.log(
  options.length
    ? 'Answer: ' + (choice?.[1] ?? 'unknown')
    : JSON.stringify({ tool, args, answer }),
);
