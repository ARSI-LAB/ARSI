import { execFile } from 'node:child_process';
import {
  existsSync,
  readFileSync,
  writeFileSync,
  lstatSync,
  mkdirSync,
} from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { canonical, digest } from '../../shared/json.js';
import type { ExperienceLibrary } from './experience-library.js';
import { lockHistory } from './history-lock.js';

const branch = 'refs/heads/arsi-memory';
const base = 'refs/arsi/base';
const oid = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/;
export function checkShared(value: string): string {
  if (
    !value ||
    /[\x00-\x1f]/.test(value) ||
    value.trim() !== value ||
    value.startsWith('-')
  )
    throw new Error('Invalid memory.shared Git repository.');
  if (isAbsolute(value)) return value;
  if (/^[\w.-]+@[\w.-]+:[^\s]+$/.test(value)) return value;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(
      'memory.shared must be an SSH or HTTPS Git address or an absolute local repository.',
    );
  }
  if (
    !['file:', 'ssh:', 'https:'].includes(url.protocol) ||
    url.password ||
    (url.protocol !== 'ssh:' && url.username) ||
    url.search ||
    url.hash
  )
    throw new Error(
      'memory.shared requires a Git address without embedded credentials or query parameters.',
    );
  return value;
}
function environment(remote: string): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const key of [
    'GIT_DIR',
    'GIT_INDEX_FILE',
    'GIT_WORK_TREE',
    'GIT_COMMON_DIR',
    'GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES',
    'ARSI_MEMORY_GIT_TOKEN',
  ])
    delete env[key];
  env.GIT_TERMINAL_PROMPT = '0';
  env.GCM_INTERACTIVE = 'never';
  env.GIT_SSH_COMMAND = 'ssh -o BatchMode=yes';
  const token = process.env.ARSI_MEMORY_GIT_TOKEN;
  if (token && remote.startsWith('https://')) {
    const index = Number(env.GIT_CONFIG_COUNT ?? 0);
    env.GIT_CONFIG_COUNT = String(index + 1);
    env['GIT_CONFIG_KEY_' + index] = 'http.' + remote + '.extraHeader';
    env['GIT_CONFIG_VALUE_' + index] =
      'Authorization: Basic ' +
      Buffer.from('x-access-token:' + token).toString('base64');
  }
  return env;
}

/** A private bare repository avoids checkouts, hooks, filters, and any use of the project's index or history. */
export class MemoryGit {
  private readonly root: string;
  private readonly repo: string;
  private readonly knownBlobs = new Map<string, string>();
  constructor(
    readonly lib: ExperienceLibrary,
    private readonly remote: string,
    private readonly signal?: AbortSignal,
  ) {
    checkShared(remote);
    this.root = lib.path('shared');
    this.repo = join(this.root, 'repository.git');
  }
  private async run(
    args: string[],
    input?: string,
    allowFailure = false,
  ): Promise<string> {
    return (await this.runBytes(args, input, allowFailure)).toString('utf8');
  }
  private async runBytes(
    args: string[],
    input?: string,
    allowFailure = false,
  ): Promise<Buffer> {
    this.signal?.throwIfAborted();
    return new Promise<Buffer>((resolve, reject) => {
      const child = execFile(
        'git',
        [
          '-c',
          'core.hooksPath=' + join(this.root, 'disabled-hooks'),
          '-c',
          'http.followRedirects=false',
          '-c',
          'protocol.ext.allow=never',
          '--git-dir=' + this.repo,
          ...args,
        ],
        {
          cwd: this.root,
          windowsHide: true,
          env: environment(this.remote),
          signal: this.signal,
          timeout: 60000,
          maxBuffer: 256 * 1024 * 1024,
          encoding: 'buffer',
        },
        (error, out, err) => {
          if (!error) return resolve(out);
          if (allowFailure && error.code === 1) return resolve(Buffer.alloc(0));
          const message = err.toString('utf8');
          // Never repeat command lines, remote URLs, credential helper output or authorization headers.
          const reason = error.killed
            ? 'timed out'
            : error.code === 'ENOENT'
              ? 'Git not installed'
              : /authentication|permission denied|could not read username/i.test(
                    message,
                  )
                ? 'access denied'
                : /non-fast-forward|fetch first|rejected/i.test(message)
                  ? 'remote changed or push rejected'
                  : 'check repository access and contents';
          reject(
            this.signal?.aborted
              ? this.signal.reason
              : new Error('Memory Git ' + args[0] + ' failed: ' + reason),
          );
        },
      );
      child.stdin?.on('error', (err) => {
        if ((err as NodeJS.ErrnoException).code !== 'EPIPE') reject(err);
      });
      child.stdin?.end(input);
    });
  }
  async exclusive<T>(action: () => Promise<T>): Promise<T> {
    mkdirSync(this.lib.path('shared'), { recursive: true });
    const release = await lockHistory(join(this.root, 'sync'));
    try {
      const binding = join(this.root, 'binding.json');
      for (const path of [binding, this.repo])
        if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink())
          throw new Error('Invalid Memory sharing directory.');
      this.lib.write(() => {
        if (existsSync(binding)) {
          if (
            readFileSync(binding, 'utf8') !== canonical({ remote: this.remote })
          )
            throw new Error(
              'Memory library is already bound to a different shared repository.',
            );
        } else
          writeFileSync(binding, canonical({ remote: this.remote }), {
            mode: 0o600,
            flag: 'wx',
          });
      });
      if (!existsSync(join(this.repo, 'HEAD')))
        await this.run(['init', '--bare', '--quiet', this.repo]);
      return await action();
    } finally {
      await release();
    }
  }
  async fetch(): Promise<string | null> {
    const listed = (
      await this.run(['ls-remote', '--heads', '--', this.remote, branch])
    ).trim();
    if (!listed) return null;
    await this.run([
      'fetch',
      '--quiet',
      '--no-tags',
      '--no-recurse-submodules',
      '--',
      this.remote,
      branch,
    ]);
    const rev = (
      await this.run(['rev-parse', '--verify', 'FETCH_HEAD'])
    ).trim();
    if (!oid.test(rev)) throw new Error('Missing shared Memory commit.');
    return rev;
  }
  async base(): Promise<string | null> {
    return (
      (
        await this.run(
          ['rev-parse', '--verify', '--quiet', base],
          undefined,
          true,
        )
      ).trim() || null
    );
  }
  async advance(rev: string): Promise<void> {
    await this.run(['update-ref', base, rev]);
  }
  async contains(rev: string, commit: string): Promise<boolean> {
    return (
      (await this.run(['merge-base', rev, commit], undefined, true)).trim() ===
      commit
    );
  }
  async files(rev: string): Promise<Map<string, unknown>> {
    const entries = (await this.run(['ls-tree', '-r', '-l', '-z', rev]))
      .split('\0')
      .filter(Boolean);
    const files = new Map<string, unknown>();
    // Git reports blob lengths in bytes, including embedded newlines in JSON.
    // Bound each subprocess buffer without spawning Git once per finding or log.
    const batch: { oid: string; path: string; bytes: number }[] = [];
    let bytes = 0;
    const flush = async (): Promise<void> => {
      if (!batch.length) return;
      const data = await this.runBytes(
        ['cat-file', '--batch'],
        batch.map((b) => b.oid + '\n').join(''),
      );
      let start = 0;
      for (const item of batch) {
        const header = item.oid + ' blob ' + item.bytes;
        const end = start + header.length;
        if (
          data.toString('ascii', start, end) !== header ||
          data[end] !== 10 ||
          data[end + 1 + item.bytes] !== 10 ||
          files.has(item.path)
        )
          throw new Error('Invalid shared Memory blob.');
        start = end + 1;
        const value: unknown = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(
            data.subarray(start, start + item.bytes),
          ),
        );
        this.knownBlobs.set(digest(value), item.oid);
        files.set(item.path, value);
        start += item.bytes + 1;
      }
      batch.length = 0;
      bytes = 0;
    };
    for (const entry of entries) {
      const match =
        /^100644 blob ([0-9a-f]+) +(\d+)\t((?:experiences\/[0-9a-fA-F-]{36}|evidence\/[0-9a-f]{64})\.json)$/.exec(
          entry,
        );
      if (!match || !oid.test(match[1]))
        throw new Error('Unexpected file in shared Memory branch.');
      const size = Number(match[2]);
      if (bytes + size > 16 * 1024 * 1024) await flush();
      batch.push({ oid: match[1], path: match[3], bytes: size });
      bytes += size;
    }
    await flush();
    return files;
  }
  async commit(
    files: Map<string, unknown>,
    parent: string | null,
  ): Promise<string> {
    const directories: string[] = [];
    for (const name of ['evidence', 'experiences']) {
      const blobs: string[] = [];
      for (const [file, data] of files) {
        if (!file.startsWith(name + '/')) continue;
        const hash =
          this.knownBlobs.get(digest(data)) ??
          (
            await this.run(['hash-object', '-w', '--stdin'], canonical(data))
          ).trim();
        blobs.push(
          '100644 blob ' + hash + '\t' + file.slice(name.length + 1) + '\n',
        );
      }
      if (blobs.length) {
        const tree = (await this.run(['mktree'], blobs.sort().join(''))).trim();
        directories.push('040000 tree ' + tree + '\t' + name + '\n');
      }
    }
    const tree = (await this.run(['mktree'], directories.join(''))).trim();
    return (
      await this.run([
        '-c',
        'user.name=ARSI Memory',
        '-c',
        'user.email=memory@arsi.invalid',
        'commit-tree',
        tree,
        ...(parent ? ['-p', parent] : []),
        '-m',
        '[feature] Synchronize Memory experiences and evidence',
      ])
    ).trim();
  }
  async push(rev: string): Promise<void> {
    await this.run([
      'push',
      '--porcelain',
      '--no-follow-tags',
      '--',
      this.remote,
      rev + ':' + branch,
    ]);
  }
}
