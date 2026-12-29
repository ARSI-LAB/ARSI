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

import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

// Bump when preparing a stable ARSI release. This is the Skill's baseline.
const RELEASE_BASELINE = '0.0.2';
const RELEASE_API =
  'https://api.github.com/repos/ARSI-LAB/ARSI/releases/latest';
const DAY = 24 * 60 * 60 * 1000;
const SUMMARY_LIMIT = 240;

function stableTag(tag) {
  return (
    typeof tag === 'string' &&
    /^v?(0|[1-9]\d{0,14})(\.(0|[1-9]\d{0,14})){2}$/.test(tag)
  );
}

function summary(body) {
  if (typeof body !== 'string') return '';
  const first = body
    .split(/\r?\n/)
    .find((line) => line.trim() && !line.trimStart().startsWith('#'));
  return (first ?? '')
    .trim()
    .replace(/^[-*] +/, '')
    .replaceAll('**', '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .slice(0, SUMMARY_LIMIT);
}

async function cachedRelease(file, now) {
  try {
    const entry = JSON.parse(await readFile(file, 'utf8'));
    const age = now - entry.checkedAt;
    if (
      Number.isFinite(entry.checkedAt) &&
      age >= 0 &&
      age < DAY &&
      stableTag(entry.tag) &&
      typeof entry.summary === 'string' &&
      entry.summary.length <= SUMMARY_LIMIT
    )
      return entry;
  } catch {
    // A missing or unreadable cache is a cache miss.
  }
}

export async function checkUpdate({
  cacheDir = join(homedir(), '.cache', 'arsi'),
  fetchRelease = fetch,
  now = Date.now(),
  baseline = RELEASE_BASELINE,
} = {}) {
  const file = join(cacheDir, 'update-check.json');
  let entry = await cachedRelease(file, now);
  if (!entry) {
    try {
      const response = await fetchRelease(RELEASE_API, {
        redirect: 'error',
        signal: AbortSignal.timeout(2000),
      });
      if (!response.ok) return { status: 'unavailable' };
      const release = await response.json();
      if (
        release.draft !== false ||
        release.prerelease !== false ||
        !stableTag(release.tag_name)
      )
        return { status: 'unavailable' };
      entry = {
        checkedAt: now,
        tag: release.tag_name,
        summary: summary(release.body),
      };
    } catch {
      return { status: 'unavailable' };
    }

    const temp = `${file}.${process.pid}.tmp`;
    try {
      await mkdir(cacheDir, { recursive: true });
      await writeFile(temp, JSON.stringify(entry), { flag: 'wx' });
      try {
        await rename(temp, file);
      } catch {
        await rm(temp, { force: true });
      }
    } catch {
      // A read-only cache does not invalidate the GitHub result.
    }
  }

  const latest = entry.tag.replace(/^v/, '');
  if (latest.localeCompare(baseline, 'en', { numeric: true }) <= 0)
    return { updateAvailable: false };
  return {
    updateAvailable: true,
    baseline,
    latest,
    url: `https://github.com/ARSI-LAB/ARSI/releases/tag/${entry.tag}`,
    summary: entry.summary,
  };
}

if (import.meta.main) console.log(JSON.stringify(await checkUpdate()));
