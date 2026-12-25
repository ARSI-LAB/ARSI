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

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import {
  command,
  git,
  modelEnvironment,
} from '../../.github/review/process.mjs';
import { changedLines, withSnapshot } from '../../.github/review/prepare.mjs';
import {
  confirmedRules,
  github,
  greenRules,
  isResolvePermissionError,
  summaryMarker,
} from '../../.github/review/github.mjs';
import {
  eligible,
  publish,
  skipped,
  sticky,
} from '../../.github/review/publish.mjs';
import { review } from '../../.github/review/review.mjs';
import { reviewPullRequest } from '../../.github/review/worker.mjs';

const head = 'a'.repeat(40);
const skillPath = '.github/review/skill/SKILL.md';
const source = new URL('../../.github/review/', import.meta.url);
const schema = JSON.parse(
  await readFile(new URL('finding.schema.json', source), 'utf8'),
);
const snapshot = {
  head,
  schema,
  changedLines: 12,
  findingLimit: 3,
  promptPath: skillPath,
  prompt: 'trusted',
  context: [],
  anchors: new Map([['diff.ts', { RIGHT: [[1, 2]], LEFT: [] }]]),
  patch: '+example',
};
const input = {
  rules: [],
  title: 'Title',
  body: 'Description',
  issues: [],
  threads: [],
};
const finding = {
  severity: 'Important',
  category: 'functional',
  finding_id: 'a',
  bug_class: 'wrong-result',
  file: 'diff.ts',
  line: 1,
  side: 'RIGHT',
  problem: 'bad',
  impact: 'wrong result',
  recommendation: 'fix',
  evidence: 'caller expects a number',
  remediation: 'return a number',
  acceptance: 'unit test',
};
const result = (findings, threads = []) => ({ findings, threads });
const ok = async () => {};
const state = { round: 0 };
const pr = { number: 12, head: { sha: head } };

test('L1 belongs to this PR, head and latest attempt', async () => {
  const fork = {
    ...pr,
    author_association: 'CONTRIBUTOR',
    labels: [],
    base: { ref: 'master' },
    head: { sha: head, ref: 'fix', repo: { id: 14 } },
  };
  const run = {
    head_sha: head,
    head_repository: { id: 14 },
    head_branch: 'fix',
    event: 'pull_request',
    pull_requests: [],
    display_title: 'L1 PR #12 ' + head,
    id: 17,
    run_attempt: 2,
  };
  let runs = [run];
  const api = github('owner/repo', undefined, async (_file, args) => {
    const path = args.find((arg) => arg.startsWith('repos/'));
    if (path.includes('/workflows/ci.yml/'))
      return JSON.stringify([{ workflow_runs: runs }]);
    if (path.includes('/runs/17/attempts/2/jobs'))
      return JSON.stringify([
        {
          jobs: [
            {
              name: 'CI / Check (Linux)',
              conclusion: 'success',
              steps: [{ name: 'Run full checks', conclusion: 'success' }],
            },
          ],
        },
      ]);
    throw new Error('Unexpected GitHub path ' + path);
  });
  assert.ok((await api.l1(fork)).includes('TypeScript typechecking'));
  runs = [
    { ...run, display_title: 'L1 PR #11 ' + head },
    { ...run, head_sha: 'b'.repeat(40) },
    { ...run, head_repository: { id: 99 } },
  ];
  assert.equal(await api.l1(fork), null);
});

test('automatic authorization waits for Linux CI without labeling the PR', async () => {
  const client = github('owner/repo', undefined, async () =>
    assert.fail('Unexpected GitHub request while CI is pending'),
  );
  for (const author_association of ['OWNER', 'MEMBER', 'COLLABORATOR']) {
    const current = {
      ...pr,
      state: 'open',
      head: { sha: head, repo: { id: 14 } },
      author_association,
      labels: [],
    };
    assert.equal(await client.authorization(current, []), 'auto');
    const api = {
      ...client,
      pr: async () => current,
      comments: async () => [],
      l1: async () => null,
    };
    assert.match(await reviewPullRequest(api, 12, 'worker', {}), /Linux/);
  }
});

test('draft polls wait for ready without reading comments, labeling or starting review', async () => {
  const current = {
    ...pr,
    state: 'open',
    draft: true,
    head: { sha: head, repo: { id: 14 } },
  };
  const api = { pr: async () => current };
  for (const manual of [false, true])
    assert.equal(
      await reviewPullRequest(api, 12, 'worker', { manual }),
      'draft',
    );

  current.draft = false;
  const calls = [];
  const ready = {
    ...api,
    comments: async () => [],
    authorization: async () => 'auto',
    markReviewStarted: async () => calls.push('label'),
    l1: async () => {
      calls.push('linux');
      return null;
    },
  };
  assert.match(await reviewPullRequest(ready, 12, 'worker', {}), /Linux/);
  assert.deepEqual(calls, ['linux']);
});

test('returning to draft suppresses publication even when snapshot preparation fails', async () => {
  let draft = false;
  const api = {
    pr: async () => ({
      ...pr,
      state: 'open',
      draft,
      head: { sha: head, repo: { id: 14 } },
      base: { ref: 'master' },
    }),
    comments: async () => [],
    authorization: async () => 'maintainer',
    l1: async () => ['unit tests and build'],
    discussions: async () => {
      draft = true;
      return { threads: [], issues: [] };
    },
    summary: async () => assert.fail('Published a summary on a draft PR'),
  };
  const config = { signal: new AbortController().signal, trusted: 'invalid' };
  assert.equal(await reviewPullRequest(api, 12, 'worker', config), 'draft');
});

test('an external PR requires only the current review label, ignoring comment commands', async () => {
  const current = {
    ...pr,
    state: 'open',
    head: { sha: head, repo: { id: 14 } },
    author_association: 'CONTRIBUTOR',
    labels: [],
  };
  const calls = [];
  const api = {
    ...github('owner/repo', undefined, async () =>
      assert.fail('Authorization made an unexpected GitHub request'),
    ),
    pr: async () => current,
    comments: async () => [
      {
        body: '/ai-review',
        author_association: 'MEMBER',
        user: { login: 'maintainer' },
      },
    ],
    markReviewStarted: async () => calls.push('label'),
    l1: async () => {
      calls.push('linux');
      return null;
    },
  };
  const poll = () =>
    reviewPullRequest(api, 12, 'worker', {
      signal: new AbortController().signal,
    });
  assert.match(await poll(), /awaiting maintainer opt-in/);
  assert.deepEqual(calls, []);
  current.labels.push({ name: 'AI-Review' });
  assert.equal(api.authorization(current), 'maintainer');
  assert.match(await poll(), /Linux/);
  assert.deepEqual(calls, ['linux']);
});

test('resolve distinguishes permission refusals from mixed GraphQL and transport failures', async () => {
  const forbidden = { type: 'FORBIDDEN', message: 'private API diagnostic' };
  const failed = { type: 'INTERNAL', message: 'Internal server error' };
  for (const [status, errors, denied] of [
    [200, [forbidden], true],
    [
      200,
      [{ message: 'You do not have permission to resolve this conversation.' }],
      true,
    ],
    [200, [forbidden, failed], false],
    [
      403,
      [{ type: 'FORBIDDEN', message: 'Secondary rate limit exceeded' }],
      false,
    ],
    [503, [forbidden], false],
    [429, [forbidden], false],
  ]) {
    const api = github(
      'owner/repo',
      undefined,
      async (_file, _args, options) => {
        await options.consumeStdout(
          Readable.from([
            'HTTP/2.0 ' +
              status +
              '\nServer: GitHub.com\r\n\r\n' +
              JSON.stringify({ errors }),
          ]),
        );
        throw new Error('gh exited 1: gh: private API diagnostic');
      },
    );
    await assert.rejects(api.resolve('thread'), (error) => {
      assert.equal(isResolvePermissionError(error), denied);
      assert.doesNotMatch(error.message, /private API diagnostic/);
      return true;
    });
  }
  for (const message of [
    'ETIMEDOUT',
    'gh exited 1: gh: dial tcp: socket: permission denied',
    'gh exited 1: gh: Internal Server Error (HTTP 503)',
  ]) {
    const transport = new Error(message);
    const api = github('owner/repo', undefined, async () => {
      throw transport;
    });
    await assert.rejects(
      api.resolve('thread'),
      (error) => error === transport && !isResolvePermissionError(error),
    );
  }
});

test('cancellation stops a launcher and its child before snapshot cleanup', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'arsi-review-abort-'));
  const controller = new AbortController();
  const callback =
    "const fs=require('node:fs'); fs.writeFileSync('ready',''); setTimeout(()=>fs.writeFileSync('late',''),1200)";
  const launch =
    "require('node:child_process').spawn(process.execPath,['-e',process.argv[1]],{stdio:'inherit'})";
  const stopped = assert.rejects(
    command(process.execPath, ['-e', launch, callback], {
      cwd: dir,
      signal: controller.signal,
    }),
    /abort/i,
  );
  try {
    const deadline = Date.now() + 10000;
    while (!existsSync(join(dir, 'ready')) && Date.now() < deadline)
      await delay(20);
    assert.ok(existsSync(join(dir, 'ready')));
    controller.abort();
    await stopped;
    await delay(1300);
    assert.equal(existsSync(join(dir, 'late')), false);
  } finally {
    controller.abort();
    await stopped;
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});

async function withReviewRepository(use) {
  const root = await mkdtemp(join(tmpdir(), 'arsi-review-test-'));
  try {
    const run = (...args) => git(root, args);
    await run('init', '--template=');
    await run('config', 'user.name', 'Review fixture');
    await run('config', 'user.email', 'fixture@invalid');
    const references = '.github/review/skill/references';
    const reference = references + '/code.md';
    await mkdir(join(root, references), { recursive: true });
    const routes = [
      { paths: ['diff.ts'], documents: [], topics: ['code', 'missing'] },
      { paths: ['untouched.ts'], documents: [], topics: ['unrelated'] },
    ];
    for (const [path, text] of [
      ['AGENTS.md', 'Rules'],
      ['.github/review/context-routes.json', JSON.stringify(routes)],
      ['.github/review/finding.schema.json', JSON.stringify(schema)],
      [skillPath, 'Trusted review'],
      [reference, 'Trusted reference'],
      [references + '/unrelated.md', 'Unrelated reference'],
      ['diff.ts', 'one\ntwo\n'],
    ])
      await writeFile(join(root, path), text);
    await run('add', '.');
    await run('-c', 'commit.gpgSign=false', 'commit', '-m', 'base');
    const base = (await run('rev-parse', 'HEAD')).trim();
    await mkdir(join(root, 'folder/.codex'), { recursive: true });
    await writeFile(join(root, 'folder/.codex/config.toml'), '# example');
    await writeFile(join(root, skillPath), 'Untrusted review');
    await writeFile(join(root, reference), 'Untrusted reference');
    await writeFile(join(root, references, 'missing.md'), 'PR-only reference');
    await writeFile(join(root, 'diff.ts'), 'one\nnew\n');
    await run('add', '.');
    await run('-c', 'commit.gpgSign=false', 'commit', '-m', 'PR head');
    const sha = (await run('rev-parse', 'HEAD')).trim();
    await run('update-ref', 'refs/pull/12/head', sha);
    const opts = {
      root,
      remote: root,
      trusted: base,
      pr: { number: 12, base: { sha: base }, head: { sha } },
    };
    await use(opts, run, reference);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
}

test('review reads trusted assets, strips nested project config and cleans the detached checkout after failure', async () => {
  await withReviewRepository(async (opts, run, reference) => {
    const { root, trusted: base } = opts;
    function assertTrustedSkill(s) {
      assert.equal(s.promptPath, skillPath);
      assert.equal(s.prompt, 'Trusted review');
      assert.deepEqual(s.context, [
        { path: 'AGENTS.md', content: 'Rules' },
        { path: reference, content: 'Trusted reference' },
      ]);
    }
    let checkout;
    await assert.rejects(
      withSnapshot(opts, async (s) => {
        checkout = s.worktree;
        assertTrustedSkill(s);
        assert.equal(existsSync(join(checkout, 'folder/.codex')), false);
        assert.equal(
          await readFile(join(checkout, 'diff.ts'), 'utf8'),
          'one\nnew\n',
        );
        assert.deepEqual(s.anchors.get('diff.ts'), {
          LEFT: [[2, 2]],
          RIGHT: [[1, 2]],
        });
        throw new Error('fixture failure');
      }),
      /fixture failure/,
    );
    assert.equal(existsSync(checkout), false);
    assert.equal(existsSync(join(root, 'folder/.codex/config.toml')), true);
    await writeFile(join(root, 'local.txt'), 'untracked');
    const before = await run('status', '--porcelain');
    await withSnapshot({ root, trusted: base }, async (s) => {
      assert.match(s.patch, /untracked/);
      assertTrustedSkill(s);
    });
    assert.equal(await run('status', '--porcelain'), before);
  });
});

test('only model activity starts automatic labeling, and label errors leave review publication intact', async () => {
  await withReviewRepository(async (opts) => {
    const current = {
      ...opts.pr,
      state: 'open',
      base: { ...opts.pr.base, ref: 'master' },
      head: { ...opts.pr.head, repo: { id: 14 } },
      author_association: 'MEMBER',
      labels: [{ name: 'bug' }],
    };
    let rejectLabel = false;
    const events = [];
    const api = {
      ...github('owner/repo', undefined, async (_file, args, { input }) => {
        assert.ok(args.includes('repos/owner/repo/issues/12/labels'));
        assert.ok(args.includes('POST'));
        assert.deepEqual(JSON.parse(input), { labels: ['ai-review'] });
        events.push('label');
        if (rejectLabel) throw new Error('Label write unavailable');
        current.labels.push({ name: 'ai-review' });
        return JSON.stringify(current.labels);
      }),
      pr: async () => current,
      comments: async () => [],
      l1: async () => ['unit tests and build'],
      discussions: async () => ({ threads: [], issues: [] }),
      summary: async (_number, _id, body) =>
        events.push(
          body.includes('AI Review Skipped') ? 'skipped' : 'published',
        ),
    };
    const config = { ...opts, signal: new AbortController().signal };
    const poll = (call, options = config) =>
      reviewPullRequest(api, 12, 'worker', options, call);
    const unavailable = async () => {
      events.push('launch');
      throw new Error('Codex authentication unavailable');
    };
    assert.match(
      await poll(unavailable, { ...config, trusted: 'invalid' }),
      /Skipped/,
    );
    assert.deepEqual(events.splice(0), ['skipped']);
    assert.match(await poll(unavailable), /Skipped/);
    assert.deepEqual(events.splice(0), ['launch', 'skipped']);

    const respond = async (
      _snapshot,
      _prompt,
      _signal,
      _verify,
      onReviewStarted,
    ) => {
      events.push('activity');
      await onReviewStarted?.();
      events.push('model result');
      return result([]);
    };
    assert.equal(await poll(respond), 'reviewed ' + current.head.sha);
    assert.deepEqual(events.splice(0), [
      'activity',
      'label',
      'model result',
      'published',
    ]);
    assert.deepEqual(current.labels, [{ name: 'bug' }, { name: 'ai-review' }]);
    assert.equal(await poll(respond), 'reviewed ' + current.head.sha);
    assert.deepEqual(events.splice(0), [
      'activity',
      'model result',
      'published',
    ]);
    current.labels = [];
    const returnToDraft = (...args) => {
      current.draft = true;
      return respond(...args);
    };
    assert.equal(await poll(returnToDraft), 'draft');
    assert.deepEqual(events.splice(0), ['activity']);
    assert.deepEqual(current.labels, []);

    current.draft = false;
    rejectLabel = true;
    assert.equal(await poll(respond), 'reviewed ' + current.head.sha);
    assert.deepEqual(events, [
      'activity',
      'label',
      'model result',
      'published',
    ]);
  });
});

test('green manifest is scoped to the successful L1 steps; Codex receives only permitted environment variables', () => {
  const job = {
    conclusion: 'success',
    steps: [
      { name: 'Run documentation checks', conclusion: 'success' },
      { name: 'Run full checks', conclusion: 'skipped' },
    ],
  };
  assert.ok(
    greenRules(job).every((rule) => !rule.includes('module boundaries')),
  );
  assert.equal(greenRules({ ...job, conclusion: 'failure' }), null);
  assert.equal(greenRules({ conclusion: 'success', steps: [] }), null);
  const env = modelEnvironment(
    {
      Path: 'tools',
      USERPROFILE: 'profile',
      GH_TOKEN: 'secret',
      HTTP_PROXY: 'http://proxy.example',
      https_proxy: 'http://secure-proxy.example',
      ALL_PROXY: 'socks5://proxy.example',
      no_proxy: 'localhost',
      GITHUB_TOKEN: 'secret',
      OTHER_API_KEY: 'secret',
      CODEX_WINDOWS_REGISTERED_CORE: 'true',
      NODE_OPTIONS: 'settings',
    },
    'empty',
  );
  assert.ok(
    Object.values(env).every(
      (value) => !['secret', 'true', 'settings'].includes(value),
    ),
  );
  assert.equal(env.Path, 'tools');
  assert.equal(env.HTTP_PROXY, 'http://proxy.example');
  assert.equal(env.https_proxy, 'http://secure-proxy.example');
  assert.equal(env.ALL_PROXY, 'socks5://proxy.example');
  assert.equal(env.no_proxy, 'localhost');
  assert.deepEqual(confirmedRules(['types'], ['package.json']), []);
  assert.deepEqual(confirmedRules(['types'], ['src/index.ts']), ['types']);
});

test('only Important candidates run a fresh verifier, with strict schema, diff and candidate checks', async () => {
  let calls = 0;
  const noIssues = await review(snapshot, input, undefined, async () => {
    calls++;
    return result([]);
  });
  assert.equal(calls, 1);
  assert.deepEqual(noIssues.findings, []);
  const decision = {
    finding_id: finding.finding_id,
    verdict: 'drop',
    evidence: 'The caller already checks the precondition.',
  };
  const adjudicate = (decisions) =>
    review(
      snapshot,
      input,
      undefined,
      async (_snapshot, _prompt, _signal, verify) =>
        verify ? { decisions } : result([finding]),
    );
  const dropped = await adjudicate([decision]);
  assert.equal(dropped.dropped, 1);
  const confirmed = await adjudicate([
    {
      ...decision,
      verdict: 'confirm',
      evidence: 'diff.ts calls the operation before checking the precondition.',
    },
  ]);
  assert.equal(confirmed.findings[0].finding_id, finding.finding_id);
  assert.match(confirmed.findings[0].evidence, /diff\.ts/);
  await assert.rejects(adjudicate([]), /Missing verifier decision/);
  await assert.rejects(
    adjudicate([decision, decision]),
    /Invalid verifier decision/,
  );
  await assert.rejects(
    adjudicate([{ ...decision, verdict: 'unverifiable' }]),
    /Review evidence unavailable/,
  );
  const discussion = { ...input, threads: [{ id: 'thread' }] };
  await assert.rejects(
    review(snapshot, discussion, undefined, async () => result([])),
    /Missing open thread/,
  );
  const retained = await review(snapshot, discussion, undefined, async () =>
    result(
      [],
      [
        {
          thread_id: 'thread',
          disposition: 'open',
          evidence: 'Awaiting evidence',
        },
      ],
    ),
  );
  assert.equal(retained.threads[0].disposition, 'open');
  await assert.rejects(
    review(snapshot, input, undefined, async () => ({ findings: [] })),
    /schema/,
  );
  await assert.rejects(
    adjudicate([{ ...decision, finding_id: 'other' }]),
    /Invalid verifier decision/,
  );
});

test('final validation allows both categories to fill and rejects either category exceeding its own limit', async () => {
  const drafts = ['functional', 'usability'].flatMap((category) =>
    Array.from({ length: snapshot.findingLimit }, (_, i) => ({
      ...finding,
      finding_id: category + '-' + i,
      severity: i === 0 ? 'Pre-existing' : 'Nit',
      category,
    })),
  );
  const submit = (findings) =>
    review(snapshot, input, undefined, async () => result(findings));
  assert.deepEqual((await submit(drafts)).findings, drafts);
  for (const category of ['functional', 'usability']) {
    const overflowing = [
      ...drafts.filter((f) => f.category === category),
      { ...finding, finding_id: 'over-limit', category },
    ];
    await assert.rejects(submit(overflowing), /Finding limit exceeded/);
  }
});

test('mixed reviews publish only GitHub-addressable Important lines and retain summary-only findings on changed files', async () => {
  const anchors = changedLines(
    [
      '@@ -2,4 +2,3 @@',
      ' unchanged',
      '-old',
      '-also old',
      '+new',
      ' unchanged',
      '@@ -17 +16,0 @@',
      '-last',
      '\\ No newline at end of file',
    ].join('\n'),
  );
  assert.deepEqual(anchors, {
    LEFT: [
      [3, 4],
      [17, 17],
    ],
    RIGHT: [[2, 4]],
  });
  const mixed = [
    { ...finding, finding_id: 'context', line: 2 },
    {
      ...finding,
      finding_id: 'deletion',
      bug_class: 'old-code',
      side: 'LEFT',
      line: 17,
    },
    {
      ...finding,
      finding_id: 'nit',
      severity: 'Nit',
      category: 'usability',
      line: 9,
    },
    { ...finding, finding_id: 'existing', severity: 'Pre-existing', line: 8 },
    {
      ...finding,
      finding_id: 'missing',
      severity: 'Nit',
      category: 'usability',
      file: 'untouched.ts',
    },
  ];
  const mixedSnapshot = {
    ...snapshot,
    anchors: new Map([['diff.ts', anchors]]),
  };
  for (const location of [
    { side: 'LEFT', line: 2 },
    { line: 7 },
    { file: 'untouched.ts' },
  ])
    await assert.rejects(
      review(mixedSnapshot, input, undefined, async () =>
        result([{ ...finding, ...location }]),
      ),
      /Important finding outside the PR diff/,
    );
  const reviewed = await review(
    mixedSnapshot,
    input,
    undefined,
    async (_snapshot, _prompt, _signal, verify) =>
      verify
        ? {
            decisions: ['context', 'deletion'].map((finding_id) => ({
              finding_id,
              verdict: 'confirm',
              evidence: 'Confirmed by the caller.',
            })),
          }
        : result(mixed),
  );
  assert.equal(reviewed.omittedAdvisories, 1);
  assert.deepEqual(
    reviewed.findings.map((f) => f.finding_id),
    ['context', 'deletion', 'nit', 'existing'],
  );
  const comments = [];
  let body;
  const api = {
    review: async (_pr, _head, pending) => comments.push(...pending),
    summary: async (_pr, _id, text) => {
      body = text;
    },
  };
  await publish(api, pr, state, 'worker', [], snapshot, reviewed, ok);
  assert.deepEqual(
    comments.map(({ side, line }) => [side, line]),
    [
      ['RIGHT', 2],
      ['LEFT', 17],
    ],
  );
  assert.match(body, /Omitted 1 advisory finding/);
  const incomplete = await review(snapshot, input, undefined, async () =>
    result([{ ...finding, severity: 'Pre-existing', file: 'untouched.ts' }]),
  );
  await publish(api, pr, state, 'worker', [], snapshot, incomplete, ok);
  assert.match(body, /Omitted 1 advisory finding/);
  assert.doesNotMatch(body, /0 issues/);
  assert.equal(comments.length, 2);
});

test('publication retains all accepted Nits by category and reconciles existing review state', async () => {
  const reviews = [],
    summaries = [];
  const api = {
    review: async (...args) => reviews.push(args),
    summary: async (...args) => summaries.push(args),
  };
  const findings = [
    finding,
    { ...finding, line: 2, finding_id: 'b' },
    ...Array.from({ length: 5 }, (_, i) => ({
      ...finding,
      severity: 'Nit',
      category: 'usability',
      finding_id: 'nit-' + i,
    })),
  ];
  const legacyNits = ['x', 'y', 'z'];
  const legacy = {
    id: 1,
    user: { login: 'worker' },
    body:
      summaryMarker +
      '\nPrevious review\n<!-- arsi-ai-review:state ' +
      Buffer.from(JSON.stringify({ round: 0, nits: legacyNits })).toString(
        'base64url',
      ) +
      ' -->',
  };
  await publish(
    api,
    pr,
    sticky([legacy], 'worker'),
    'worker',
    [],
    { ...snapshot, changedLines: 1001, findingLimit: 5 },
    { ...result(findings), dropped: 2 },
    ok,
  );
  assert.equal(reviews[0][2].length, 1);
  assert.match(reviews[0][2][0].body, /Additional occurrences/);
  assert.equal(summaries[0][1], legacy.id);
  assert.match(summaries[0][2], /Verifier dropped 2/);
  assert.match(
    summaries[0][2],
    /\| Category \| Severity \| Location \| Finding \|/,
  );
  assert.equal(
    summaries[0][2].match(/^\| functional \| Important \|/gm).length,
    2,
  );
  assert.equal(summaries[0][2].match(/^\| usability \| Nit \|/gm).length, 5);
  assert.ok(summaries[0][2].includes(skillPath));
  assert.doesNotMatch(summaries[0][2], /pending publication/);
  const owned = { id: 1, body: summaries[0][2], user: { login: 'worker' } };
  const read = sticky(
    [{ ...owned, id: 2, user: { login: 'outsider' } }, owned],
    'worker',
  );
  assert.equal(read.id, 1);
  assert.deepEqual(read.nits, legacyNits);
  assert.equal(eligible(read, head), false);
  assert.equal(eligible({ ...read, head: 'b'.repeat(40) }, head), false);
  assert.equal(eligible({ ...read, round: 3 }, 'b'.repeat(40)), false);
  assert.equal(eligible({ ...read, round: 3 }, 'b'.repeat(40), true), true);
  await publish(
    api,
    pr,
    state,
    'worker',
    [{ bug: finding.bug_class, head, resolved: false }],
    snapshot,
    { ...result(findings), dropped: 0 },
    ok,
  );
  assert.equal(reviews.length, 1);
  await skipped(api, pr, state, 'Codex authentication unavailable', ok);
  const skip = sticky([{ ...owned, body: summaries.at(-1)[2] }], 'worker');
  assert.equal(skip.round, 0);
  assert.deepEqual(skip.nits, []);
  assert.equal(eligible(skip, head), false);
  assert.equal(eligible(skip, head, true), true);
  let latest = read;
  for (const attempted of ['b'.repeat(40), 'c'.repeat(40)]) {
    await skipped(
      api,
      { ...pr, head: { sha: attempted } },
      latest,
      'timeout',
      ok,
    );
    const body = summaries.at(-1)[2];
    latest = sticky([{ ...owned, body }], 'worker');
    assert.equal(latest.round, 1);
    assert.equal(latest.head, head);
    assert.equal(latest.failed, attempted);
    assert.equal(latest.completedSummary, read.completedSummary);
    assert.match(body, /\| functional \| Important \| diff\.ts/);
    assert.match(body, /\| usability \| Nit \| diff\.ts/);
    assert.equal(body.split('AI Review Skipped').length - 1, 1);
    assert.equal(body.split('## Last completed review').length - 1, 1);
  }
  const next = { ...pr, head: { sha: latest.failed } };
  await publish(
    api,
    next,
    latest,
    'worker',
    [],
    snapshot,
    { ...result([]), dropped: 0 },
    ok,
  );
  const recovered = summaries.at(-1)[2];
  assert.doesNotMatch(recovered, /AI Review Skipped|Last completed review/);
  assert.equal(sticky([{ ...owned, body: recovered }], 'worker').round, 2);
});

test('only verified owned threads receive replies; a dispute escalates once and a resolved reply survives interruption', async () => {
  const calls = [];
  const api = Object.fromEntries(
    ['summary', 'resolve', 'reply'].map((op) => [
      op,
      async (...args) => calls.push([op, ...args]),
    ]),
  );
  const t = {
    id: 'node1',
    root: { fullDatabaseId: '4708031212' },
    head: 'b'.repeat(40),
    resolved: false,
    replies: [{ author: 'contributor', body: 'rationale' }],
  };
  const up = (thread, disposition) =>
    publish(
      api,
      pr,
      state,
      'worker',
      [thread],
      snapshot,
      {
        ...result([], [{ thread_id: t.id, disposition, evidence: 'evidence' }]),
        dropped: 0,
      },
      ok,
    );
  await up(t, 'disagree');
  const reply = calls.find(([op]) => op === 'reply');
  assert.match(reply[3], /\[needs-human\]/);
  assert.equal(
    calls.some(([op]) => op === 'resolve'),
    false,
  );
  await up({ ...t, replies: [{ author: 'worker', body: reply[3] }] }, 'fixed');
  assert.equal(calls.filter(([op]) => op === 'reply').length, 1);
  await up(t, 'fixed');
  const fixed = calls.filter(([op]) => op === 'reply').at(-1)[3];
  await up({ ...t, replies: [{ author: 'worker', body: fixed }] }, 'fixed');
  assert.equal(calls.filter(([op]) => op === 'reply').length, 2);
  assert.equal(calls.filter(([op]) => op === 'resolve').length, 2);
});

test('Triage can finish a review and leave verified threads for manual resolution', async () => {
  await withReviewRepository(async (opts) => {
    const worker = 'triage-worker';
    const threads = ['fixed', 'accepted'].map((kind) => ({
      id: 'verified-' + kind,
      root: { fullDatabaseId: kind },
      head,
      bug: finding.bug_class,
      resolved: false,
      replies: [
        {
          author: 'contributor',
          body: '<!-- arsi-ai-review:action ' + head + ' fixed -->\n',
        },
      ],
    }));
    const actions = threads.map((t) => ({
      thread_id: t.id,
      disposition: t.root.fullDatabaseId,
      evidence: 'Checked the change.',
    }));
    const attempts = [];
    const comments = [];
    const api = {
      ...github('owner/repo', undefined, async (_exe, _args, { input }) => {
        const { query, variables } = JSON.parse(input);
        assert.match(query, /resolveReviewThread/);
        attempts.push(variables.id);
        return JSON.stringify({
          errors: [
            {
              type: 'FORBIDDEN',
              message: 'Resource not accessible by integration',
            },
          ],
        });
      }),
      pr: async () => ({
        ...opts.pr,
        state: 'open',
        head: { ...opts.pr.head, repo: { id: 14 } },
        labels: [{ name: 'ai-review' }],
      }),
      comments: async () => comments,
      discussions: async () => ({ threads, issues: [] }),
      l1: async () => ['unit tests and build'],
      reply: async (_number, id, body) => {
        threads
          .find((t) => t.root.fullDatabaseId === id)
          .replies.push({ author: worker, body });
      },
      summary: async (_number, _id, body) => {
        comments[0] = { id: 1, user: { login: worker }, body };
      },
    };
    const second = { ...pr, head: { sha: opts.pr.base.sha } };
    await publish(
      api,
      second,
      { ...state, round: 1 },
      worker,
      threads,
      snapshot,
      { ...result([finding], actions), dropped: 0 },
      ok,
    );
    const saved = sticky(comments, worker);
    assert.equal(saved.round, 2);
    assert.equal(eligible(saved, second.head.sha), false);
    for (const thread of threads) {
      assert.equal(thread.replies.length, 2);
      const body = thread.replies[1].body;
      assert.ok(
        body.startsWith(
          '<!-- arsi-ai-review:action ' +
            second.head.sha +
            ' ' +
            thread.root.fullDatabaseId +
            ' -->\n',
        ),
      );
      assert.match(body, /Resolve conversation/);
    }
    const respond = async (_snapshot, prompt) => {
      for (const thread of threads) assert.ok(!prompt.includes(thread.id));
      return result([]);
    };
    const config = { ...opts, signal: new AbortController().signal };
    assert.equal(
      await reviewPullRequest(api, pr.number, worker, config, respond),
      'reviewed ' + opts.pr.head.sha,
    );
    assert.equal(sticky(comments, worker).round, 3);
    assert.deepEqual(
      attempts,
      threads.map((t) => t.id),
    );
    assert.ok(threads.every((t) => t.replies.length === 2));
  });
});

test('a transient resolve failure propagates and the same head retries only the missing write', async () => {
  const t = {
    id: 'thread',
    head: 'b'.repeat(40),
    resolved: false,
    replies: [],
    root: { fullDatabaseId: 123 },
  };
  const writes = [];
  const failure = new Error('502 Bad Gateway');
  const api = {
    reply: async (_number, _id, body) => {
      t.replies.push({ author: 'worker', body });
      writes.push('reply');
    },
    resolve: async () => {
      writes.push('resolve');
      throw failure;
    },
    summary: async () => writes.push('summary'),
  };
  const up = (actions) =>
    publish(
      api,
      pr,
      state,
      'worker',
      [t],
      snapshot,
      { ...result([], actions), dropped: 0 },
      ok,
    );
  await assert.rejects(
    up([{ thread_id: t.id, disposition: 'fixed', evidence: 'Confirmed.' }]),
    failure,
  );
  assert.deepEqual(writes, ['reply', 'resolve']);
  api.resolve = async () => writes.push('resolve');
  await up([]);
  assert.deepEqual(writes, ['reply', 'resolve', 'resolve', 'summary']);
});
