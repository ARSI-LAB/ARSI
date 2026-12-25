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

import { confirmedRules, github } from './github.mjs';
import { withSnapshot } from './prepare.mjs';
import { review, skipReason } from './review.mjs';
import { eligible, publish, settled, skipped, sticky } from './publish.mjs';

class DraftPullRequest extends Error {}

export async function reviewPullRequest(api, number, login, config, call) {
  const pr = await api.pr(number);
  if (pr.state !== 'open' || !pr.head.repo) return 'closed or unavailable';
  if (pr.draft) return 'draft';
  try {
    return await reviewReadyPullRequest(api, pr, login, config, call);
  } catch (error) {
    if (error instanceof DraftPullRequest) return 'draft';
    throw error;
  }
}

async function reviewReadyPullRequest(api, pr, login, config, call) {
  const { number } = pr;
  const authorization = await api.authorization(pr);
  if (!authorization) return 'awaiting maintainer opt-in';
  const state = sticky(await api.comments(number), login);
  if (!eligible(state, pr.head.sha, config.manual))
    return 'already reviewed, deferred or round limit reached';
  const rules = await api.l1(pr);
  if (!rules)
    return 'awaiting successful CI / Check (Linux) on the current head';

  async function fresh() {
    const current = await api.pr(number);
    if (current.draft) throw new DraftPullRequest();
    if (
      current.state !== 'open' ||
      current.head.sha !== pr.head.sha ||
      current.base.ref !== pr.base.ref
    )
      throw new Error('PR changed during review');
    if (!(await api.authorization(current)))
      throw new Error('Maintainer opt-in was withdrawn');
    return current;
  }
  async function markReviewStarted(activitySignal = config.signal) {
    try {
      const current = await fresh();
      activitySignal.throwIfAborted();
      await api.markReviewStarted(current);
    } catch (error) {
      if (error instanceof DraftPullRequest || activitySignal.aborted)
        throw error;
      console.warn('#' + number + ': could not add the AI review label.');
    }
  }
  const { threads, issues } = await api.discussions(number, login);
  const open = threads.filter(
    (t) => !t.resolved && t.head !== pr.head.sha && !settled(t, login),
  );
  let snapshotInfo, result;
  try {
    await withSnapshot(
      { ...config, pr, previous: state.head },
      async (snapshot) => {
        await fresh();
        snapshotInfo = {
          context: snapshot.context.map(({ path }) => ({ path })),
          promptPath: snapshot.promptPath,
        };
        result = await review(
          snapshot,
          {
            title: pr.title,
            body: pr.body,
            issues,
            threads: open,
            rules: confirmedRules(rules, snapshot.fullPaths),
          },
          config,
          call,
          authorization === 'auto' ? markReviewStarted : undefined,
        );
      },
    );
  } catch (error) {
    if (error instanceof DraftPullRequest || config.signal.aborted) throw error;
    const reason = skipReason(error);
    await skipped(api, pr, state, reason, fresh);
    return 'AI Review Skipped (' + reason + ')';
  }
  // Reconcile real GitHub state before publishing, including writes acknowledged late.
  if (!(await api.l1(await fresh())))
    return 'CI / Check (Linux) changed during review';
  const latest = sticky(await api.comments(number), login);
  if (latest.head !== state.head || latest.round !== state.round)
    return 'another review already published';
  const currentThreads = (await api.discussions(number, login)).threads;
  await publish(
    api,
    pr,
    latest,
    login,
    currentThreads,
    snapshotInfo,
    result,
    fresh,
  );
  return 'reviewed ' + pr.head.sha;
}

export async function run(config) {
  if (config.mode === 'local') {
    await withSnapshot(config, async (snapshot) => {
      if (!snapshot.patch) {
        console.log('No local changes from origin/master.');
        return;
      }
      const result = await review(
        snapshot,
        {
          title: 'Local pre-PR review',
          body: '',
          issues: [],
          threads: [],
          rules: [],
        },
        config,
      );
      console.log(JSON.stringify(result, null, 2));
    });
    return;
  }
  const api = github(config.repo, config.signal);
  const login = await api.login();
  const numbers = config.pr
    ? [config.pr]
    : (await api.list()).map((pr) => pr.number);
  let failures = 0;
  for (const number of numbers) {
    try {
      console.log(
        '#' +
          number +
          ': ' +
          (await reviewPullRequest(api, number, login, config)),
      );
    } catch (error) {
      if (config.signal.aborted) throw error;
      failures++;
      // Error bodies can contain PR-controlled text or sensitive authentication diagnostics.
      console.error(
        '#' +
          number +
          ': GitHub or review orchestration failed (' +
          skipReason(error) +
          '); verify connectivity, permissions and the trusted checkout.',
      );
    }
  }
  if (failures)
    throw new Error('Could not finish ' + failures + ' pull request(s)');
}
