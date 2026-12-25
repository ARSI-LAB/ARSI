import { multiply } from './arithmetic.mjs';
let prompt = '';
for await (const chunk of process.stdin) prompt += chunk;
const [, a, b] = /(\d+) times (\d+)/i.exec(prompt) ?? [];
const answer = multiply(Number(a), Number(b));
const choice = [...prompt.matchAll(/([ABCD])\)\s*(\d+)/g)].find(
  (m) => Number(m[2]) === answer,
);
console.log('Answer: ' + (choice?.[1] ?? 'unknown'));
