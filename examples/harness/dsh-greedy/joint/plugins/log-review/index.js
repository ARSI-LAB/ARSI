import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const name = 'log-review';
export const inject = ['systemPrompt'];

export function apply(ctx) {
  const log = fileURLToPath(new URL('./deploy.log.txt', import.meta.url));
  const guide = readFileSync(new URL('./review.md', import.meta.url), 'utf8');
  ctx.systemPrompt.section({
    name: 'deployment:review',
    order: 3300,
    interpolate: false,
    text: `Deployment log: ${log}\n${guide}`,
  });
}
