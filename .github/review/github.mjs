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

import { text } from 'node:stream/consumers';
import { command } from './process.mjs';

export const summaryMarker = '<!-- arsi-ai-review:summary -->';
const member = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);
const reviewLabel = 'ai-review';
const hasReviewLabel = (labels) =>
  labels.some((label) => label.name.toLowerCase() === reviewLabel);

export function isResolvePermissionError(error) {
  const message = error?.message ?? '';
  if (/rate[\s_-]*limit|HTTP (?:429|5\d\d)\b/i.test(message)) return false;
  const code = error?.type ?? error?.extensions?.code ?? error?.code;
  if (code) return code === 'FORBIDDEN';
  if (/[\r\n]/.test(message)) return false;
  const reason = message
    .replace(/^(?:gh exited 1: )?(?:gh: )?(?:GraphQL: )?/i, '')
    .replace(/^(?:you|(?:the )?(?:viewer|user|account)) /i, '');
  return /^(?:forbidden|permission denied|resource not accessible by (?:integration|personal access token)|lacks? (?:the )?permission|(?:does|do) not have (?:the )?(?:required )?permission)\b/i.test(
    reason,
  );
}

export function confirmedRules(rules, files) {
  // A green job label cannot attest that a PR editing the gate kept its rules.
  const gateInput =
    /^(?:\.github\/(?:actions|workflows)\/|scripts\/|tests\/|package\.json$|pnpm[-.]|\.pnpmfile|\.npmrc$|tsconfig(?:\.|$)|eslint\.config\.|\.prettier|\.gitattributes$|\.editorconfig$|web\/vite\.config\.)/;
  return files.some((path) => gateInput.test(path)) ? [] : rules;
}

export function greenRules(job) {
  if (job?.conclusion !== 'success') return null;
  const passed = new Set(
    job.steps.filter((s) => s.conclusion === 'success').map((s) => s.name),
  );
  const full = passed.has('Run full checks');
  if (!full && !passed.has('Run documentation checks')) return null;
  const rules = [
    'formatting (checked paths)',
    'bilingual structural pairing and same-PR sync',
    'TypeScript guide snippets',
    'rule document budgets',
    'relative links/anchors and historical document discipline',
  ];
  if (full)
    rules.push(
      'TypeScript typechecking',
      'ESLint type safety, promises, empty catch and Hooks',
      'useEffect boundary',
      'module boundaries and plugin layout',
      'unit tests and build',
    );
  if (passed.has('Run bridge tests')) rules.push('bridge Python tests');
  return rules;
}

export function github(repo, signal, execute = command) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo))
    throw new Error('Invalid GitHub owner/repository');
  const [owner, name] = repo.split('/');
  const base = 'repos/' + repo;
  const gh = (args, input, consumeStdout) =>
    execute('gh', ['api', '--hostname', 'github.com', ...args], {
      signal,
      input,
      consumeStdout,
      env: { ...process.env, GH_PROMPT_DISABLED: '1' },
    });
  const api = async (path, method, data) =>
    JSON.parse(
      await gh(
        [
          path,
          ...(method ? ['-X', method] : []),
          ...(data ? ['--input', '-'] : []),
        ],
        data && JSON.stringify(data),
      ),
    );
  const pages = async (path, field) => {
    const all = JSON.parse(
      await gh([
        '--paginate',
        '--slurp',
        path + (path.includes('?') ? '&' : '?') + 'per_page=100',
      ]),
    );
    return all.flatMap((page) => (field ? page[field] : page));
  };
  const graphql = async (query, variables) => {
    // gh prints the structured GraphQL response on stdout even when it exits 1.
    let body, cliError;
    try {
      const output = await gh(
        ['graphql', '--include', '-X', 'POST', '--input', '-'],
        JSON.stringify({ query, variables }),
        async (stdout) => {
          body = await text(stdout);
        },
      );
      body ??= output;
    } catch (error) {
      if (!body || !error.message.startsWith('gh exited 1:')) throw error;
      cliError = error;
    }
    const headers = body.match(/^HTTP\/\S+ (\d{3})\b[\s\S]*?\r?\n\r?\n/);
    if (headers) {
      const status = Number(headers[1]);
      if (status >= 400 && status !== 403)
        throw new Error('GitHub GraphQL HTTP ' + status);
      body = body.slice(headers[0].length);
    }
    let result;
    try {
      result = JSON.parse(body);
    } catch {
      throw cliError ?? new Error('Invalid GitHub GraphQL response');
    }
    if (result.errors?.length) {
      if (result.errors.every(isResolvePermissionError))
        throw Object.assign(new Error('GitHub GraphQL permission denied'), {
          code: 'FORBIDDEN',
        });
      throw new Error('GitHub GraphQL request failed');
    }
    if (cliError) throw cliError;
    return result.data;
  };
  function authorization(pr) {
    if (member.has(pr.author_association)) return 'auto';
    return hasReviewLabel(pr.labels) ? 'maintainer' : null;
  }
  async function markReviewStarted(pr) {
    if (!member.has(pr.author_association) || hasReviewLabel(pr.labels)) return;
    const labels = await api(
      base + '/issues/' + pr.number + '/labels',
      'POST',
      {
        labels: [reviewLabel],
      },
    );
    if (!hasReviewLabel(labels))
      throw new Error('Automatic review label missing');
  }
  async function l1(pr) {
    // Only the named workflow's latest run for this PR snapshot may enable L2.
    const runs = await pages(
      base +
        '/actions/workflows/ci.yml/runs?event=pull_request&head_sha=' +
        pr.head.sha,
      'workflow_runs',
    );
    const run = runs
      .filter(
        (r) =>
          r.head_sha === pr.head.sha &&
          r.head_repository?.id === pr.head.repo?.id &&
          r.head_branch === pr.head.ref &&
          r.event === 'pull_request' &&
          (r.pull_requests?.some(
            (p) =>
              p.number === pr.number &&
              p.base.ref === pr.base.ref &&
              p.head.sha === pr.head.sha,
          ) ||
            (!r.pull_requests?.length &&
              r.display_title === 'L1 PR #' + pr.number + ' ' + pr.head.sha)),
      )
      .sort((a, b) => b.id - a.id)[0];
    if (!run) return null;
    const jobs = await pages(
      base +
        '/actions/runs/' +
        run.id +
        '/attempts/' +
        run.run_attempt +
        '/jobs',
      'jobs',
    );
    return greenRules(jobs.find((j) => j.name === 'CI / Check (Linux)'));
  }
  async function discussions(number, login) {
    const roots = [];
    let cursor = null;
    let issues;
    do {
      const data = await graphql(
        'query($owner:String!,$name:String!,$number:Int!,$cursor:String){repository(owner:$owner,name:$name){pullRequest(number:$number){closingIssuesReferences(first:100){nodes{number title body repository{nameWithOwner}}} reviewThreads(first:100,after:$cursor){nodes{id isResolved comments(first:1){nodes{fullDatabaseId author{login} body path line originalLine}}} pageInfo{hasNextPage endCursor}}}}}',
        { owner, name, number, cursor },
      );
      const pr = data.repository.pullRequest;
      issues = pr.closingIssuesReferences.nodes.filter(
        (i) => i.repository.nameWithOwner.toLowerCase() === repo.toLowerCase(),
      );
      for (const thread of pr.reviewThreads.nodes) {
        const first = thread.comments.nodes[0];
        const mark = first?.body.match(
          /^<!-- arsi-ai-review:thread ([a-f0-9]{40}) ([a-z0-9-]+) -->\n/,
        );
        if (mark && first.author?.login === login)
          roots.push({
            id: thread.id,
            resolved: thread.isResolved,
            head: mark[1],
            bug: mark[2],
            root: first,
            replies: [],
          });
      }
      cursor = pr.reviewThreads.pageInfo.hasNextPage
        ? pr.reviewThreads.pageInfo.endCursor
        : null;
    } while (cursor);
    if (roots.length) {
      const byId = new Map(
        roots.map((thread) => [String(thread.root.fullDatabaseId), thread]),
      );
      for (const reply of await pages(
        base + '/pulls/' + number + '/comments',
      )) {
        byId
          .get(String(reply.in_reply_to_id))
          ?.replies.push({ author: reply.user.login, body: reply.body });
      }
    }
    return { threads: roots, issues };
  }
  return {
    login: async () => (await api('user')).login,
    list: () => pages(base + '/pulls?state=open'),
    pr: (n) => api(base + '/pulls/' + n),
    comments: (n) => pages(base + '/issues/' + n + '/comments'),
    authorization,
    markReviewStarted,
    l1,
    discussions,
    summary: (n, id, body) =>
      api(
        id
          ? base + '/issues/comments/' + id
          : base + '/issues/' + n + '/comments',
        id ? 'PATCH' : 'POST',
        { body },
      ),
    review: (n, head, comments) =>
      api(base + '/pulls/' + n + '/reviews', 'POST', {
        event: 'COMMENT',
        body:
          'Verified Important findings for ' +
          head +
          '. See the inline threads.',
        commit_id: head,
        comments,
      }),
    reply: (n, id, body) =>
      api(base + '/pulls/' + n + '/comments/' + id + '/replies', 'POST', {
        body,
      }),
    resolve: (id) =>
      graphql(
        'mutation($id:ID!){resolveReviewThread(input:{threadId:$id}){thread{id isResolved}}}',
        { id },
      ),
  };
}
