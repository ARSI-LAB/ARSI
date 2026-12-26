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

import { isResolvePermissionError, summaryMarker } from './github.mjs';

const lastReviewHeading = '\n\n## Last completed review\n\n';

export function sticky(comments, login) {
  const comment = comments.find(
    (c) => c.user.login === login && c.body.startsWith(summaryMarker + '\n'),
  );
  if (!comment) return { round: 0 };
  const match = comment.body.match(
    /\n<!-- arsi-ai-review:state ([A-Za-z0-9_-]+) -->$/,
  );
  if (!match) throw new Error('Unreadable AI review summary state');
  const state = JSON.parse(Buffer.from(match[1], 'base64url').toString());
  if (
    !Number.isSafeInteger(state.round) ||
    state.round < 0 ||
    (state.nits !== undefined &&
      (!Array.isArray(state.nits) || state.nits.length > 3)) ||
    (state.reviewed !== undefined &&
      (!Array.isArray(state.reviewed) ||
        state.reviewed.some((sha) => !/^[a-f0-9]{40}$/.test(sha)))) ||
    (state.head && !/^[a-f0-9]{40}$/.test(state.head))
  )
    throw new Error('Invalid AI review summary state');
  let completedSummary = comment.body.slice(
    summaryMarker.length + 1,
    match.index,
  );
  if (state.failed) {
    const heading = completedSummary.indexOf(lastReviewHeading);
    completedSummary =
      heading < 0
        ? ''
        : completedSummary.slice(heading + lastReviewHeading.length);
  }
  return { ...state, id: comment.id, completedSummary };
}

export function eligible(state, head, manual = false, now = Date.now()) {
  return (
    state.head !== head &&
    !state.reviewed?.includes(head) &&
    (manual ||
      (state.round < 3 && !(state.failed === head && state.retryAt > now)))
  );
}

function summary(text, state) {
  // Older workers require the historical Nit IDs when reading sticky state.
  const { id, completedSummary, nits = [], ...metadata } = state;
  return (
    summaryMarker +
    '\n' +
    text +
    '\n<!-- arsi-ai-review:state ' +
    Buffer.from(JSON.stringify({ ...metadata, nits })).toString('base64url') +
    ' -->'
  );
}

// Escape model-supplied HTML, Markdown syntax and mention triggers.
function plain(value) {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/@/g, '＠')
    .replace(/[\\\x60*_[\]~|!#]/g, '\\$&')
    .replace(/\s+/g, ' ')
    .trim();
}

function threadBody(head, f, related) {
  return [
    '<!-- arsi-ai-review:thread ' + head + ' ' + f.bug_class + ' -->',
    '**[Important]** ' + f.bug_class + ' / ' + f.finding_id,
    '**Problem** ' + plain(f.problem),
    '**Impact** ' + plain(f.impact),
    '**Recommendation** ' + plain(f.recommendation),
    '<details><summary>Evidence, remediation and acceptance</summary>',
    plain(f.file) +
      ' (' +
      f.side +
      ' line ' +
      f.line +
      '). ' +
      plain(f.evidence),
    '**Remediation** ' + plain(f.remediation),
    '**Acceptance** ' + plain(f.acceptance),
    related.length
      ? 'Additional occurrences: ' +
        related
          .map((r) => plain(r.file) + ' (' + r.side + ' ' + r.line + ')')
          .join(', ')
          .slice(0, 10000)
      : '',
    '</details>',
  ]
    .filter(Boolean)
    .join('\n\n')
    .replace(' -->\n\n', ' -->\n');
}

const actionMarker = (head, kind) =>
  '<!-- arsi-ai-review:action ' + head + ' ' + kind + ' -->';
export function settled(thread, login) {
  for (const reply of thread.replies) {
    if (reply.author !== login) continue;
    const match =
      /^<!-- arsi-ai-review:action ([a-f0-9]{40}) (disagree|fixed|accepted) -->\n/.exec(
        reply.body,
      );
    if (match) return { head: match[1], disposition: match[2] };
  }
}

export async function skipped(api, pr, state, reason, fresh) {
  const previous = state.head
    ? lastReviewHeading +
      (state.completedSummary ||
        `Reviewed ${state.head}. See the existing inline review threads for findings.`)
    : '';
  await fresh();
  await api.summary(
    pr.number,
    state.id,
    summary(
      '⚠️ AI Review Skipped (' +
        reason +
        ') — proceed with standard full manual review.\n\nAttempted head ' +
        pr.head.sha +
        '. Completed rounds: ' +
        state.round +
        '.' +
        previous,
      { ...state, failed: pr.head.sha, retryAt: Date.now() + 30 * 60_000 },
    ),
  );
}

export async function publish(
  api,
  pr,
  state,
  login,
  threads,
  snapshot,
  result,
  fresh,
) {
  const head = pr.head.sha;
  const { findings } = result;
  const important = Map.groupBy(
    findings.filter((f) => f.severity === 'Important'),
    (f) => f.bug_class,
  );
  const pending = [];
  for (const [bug, group] of important) {
    if (threads.some((t) => t.bug === bug && (!t.resolved || t.head === head)))
      continue;
    const [first, ...related] = group;
    pending.push({
      path: first.file,
      side: first.side,
      line: first.line,
      body: threadBody(head, first, related),
    });
  }
  const slots = Math.max(0, 10 - threads.filter((t) => t.head === head).length);
  if (pending.length && slots > 0) {
    await fresh();
    await api.review(pr.number, head, pending.slice(0, slots));
  }
  for (const t of threads) {
    if (t.resolved || t.head === head) continue;
    const previous = settled(t, login);
    if (previous) {
      // Resume an interrupted resolve on this head using the published decision.
      if (previous.head !== head || previous.disposition === 'disagree')
        continue;
    } else {
      const action = result.threads.find((a) => a.thread_id === t.id);
      if (!action || action.disposition === 'open') continue;
      const disagree = action.disposition === 'disagree';
      if (
        disagree &&
        !t.replies.some(
          (r) =>
            r.author !== login ||
            !r.body.startsWith('<!-- arsi-ai-review:action '),
        )
      )
        continue;
      await fresh();
      const message = disagree
        ? '[needs-human] ' +
          plain(action.evidence) +
          '\n\nFixing agents: stop pushing speculative changes. Ask the author or maintainer to adjudicate this thread directly.'
        : 'Verified ' +
          action.disposition +
          ' at ' +
          head +
          '. ' +
          plain(action.evidence) +
          '\n\nIf the thread remains open, the PR author or a maintainer can select **Resolve conversation** after confirming.';
      await api.reply(
        pr.number,
        t.root.fullDatabaseId,
        actionMarker(head, action.disposition) + '\n' + message,
      );
      if (disagree) continue;
    }
    await fresh();
    try {
      await api.resolve(t.id);
    } catch (error) {
      if (!isResolvePermissionError(error)) throw error;
      console.warn(
        '#' +
          pr.number +
          ': permission denied resolving review thread ' +
          t.id +
          '.',
      );
    }
  }
  const round = state.round + 1;
  let body = findings.length
    ? '**' + findings.length + ' finding(s)**'
    : result.omittedAdvisories
      ? '**No publishable findings**'
      : '**0 issues in the reviewed changes**';
  body +=
    '\n\nReviewed ' +
    head +
    ' · Round ' +
    Math.min(round, 3) +
    '/3' +
    (round > 3 ? ' (manual run ' + round + ')' : '') +
    '. Verifier dropped ' +
    result.dropped +
    '.';
  if (result.omittedAdvisories)
    body +=
      ' Omitted ' +
      result.omittedAdvisories +
      ' advisory finding(s) on files outside the PR diff.';
  body +=
    '\n\nTrusted context: ' +
    [snapshot.promptPath, ...snapshot.context.map((doc) => doc.path)]
      .map(plain)
      .join(', ') +
    '.';
  if (findings.length) {
    body +=
      '\n\n| Category | Severity | Location | Finding |\n| --- | --- | --- | --- |';
    for (const [index, f] of findings.entries()) {
      const row =
        '\n| ' +
        f.category +
        ' | ' +
        f.severity +
        ' | ' +
        plain(f.file) +
        ' (' +
        f.side +
        ' ' +
        f.line +
        ') | ' +
        plain(f.problem) +
        ' |';
      if (body.length + row.length > 55000) {
        body +=
          '\n\nAdditional findings omitted from this table: ' +
          (findings.length - index) +
          '.';
        break;
      }
      body += row;
    }
  }
  if (pending.length > slots)
    body +=
      '\n\nInline thread cap reached. Inspect the remaining Important findings in this table.';
  if (round >= 3)
    body +=
      '\n\nPause and re-evaluate the overall approach with a maintainer. Further reviews require manual invocation.';
  await fresh();
  await api.summary(
    pr.number,
    state.id,
    summary(body, {
      round,
      head,
      nits: state.nits,
      reviewed: [
        ...new Set([
          ...(state.reviewed ?? []),
          ...(state.head ? [state.head] : []),
          head,
        ]),
      ],
    }),
  );
}
