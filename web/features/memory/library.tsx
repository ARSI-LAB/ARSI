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

import React, { useState } from 'react';
import { memoryPageSize } from '../../../src/shared/experience.js';
import type {
  ExperienceDetail,
  Observation,
} from '../../../src/contracts/models/experience.js';
import { route } from '../../app/routing';
import { useRoute, replaceRouteSelection } from '../../app/use-route';
import { Pagination, QueryError } from '../../components/observation-feedback';
import { Input } from '../../components/ui/input';
import { useCorrectPageOffset } from '../../hooks/use-correct-page-offset';
import { useMemory } from './use-memory';
import { Icon } from './icons';
import { Material } from './material';
import { Editor, type Target } from './editor';
import '../../styles/memory.css';

function memoryRoute(
  library: string,
  topic?: string,
  search?: string,
  offset?: number,
): string {
  return route(null, 'memory', undefined, undefined, {
    library,
    topic,
    search,
    offset,
  });
}
function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}
function Highlight({
  text,
  query,
}: {
  text: string;
  query: string;
}): React.ReactNode {
  if (!query) return text;
  const terms = [
    ...new Set(
      query.split(/\s+/u).filter((word) => /[\p{L}\p{N}]/u.test(word)),
    ),
  ].sort((a, b) => b.length - a.length);
  if (!terms.length) return text;
  const escaped = terms.map((term) =>
    term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
  );
  return text
    .split(new RegExp('(' + escaped.join('|') + ')', 'giu'))
    .map((part, index) => (index % 2 ? <mark key={index}>{part}</mark> : part));
}

function FindingText({
  item,
  query = '',
  names,
  show,
}: {
  item: Observation;
  query?: string;
  names: Record<string, string>;
  show?: (ref: string) => void;
}): React.JSX.Element {
  return (
    <div className="memory-finding-body">
      <h4>
        <Highlight text={item.finding} query={query} />
      </h4>
      {item.conditions ? (
        <dl className="memory-conditions" aria-label="Conditions">
          {Object.entries(item.conditions).map(([name, value]) => (
            <div key={name}>
              <dt>{name}</dt>
              <dd>
                {typeof value === 'string' ? value : JSON.stringify(value)}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      {item.advice ? (
        <p className="memory-advice">
          <span>Advice</span> <Highlight text={item.advice} query={query} />
        </p>
      ) : null}
      <time dateTime={item.updatedAt} title={item.updatedAt}>
        Updated {new Date(item.updatedAt).toLocaleString()}
      </time>
      {show ? (
        <p className="memory-evidence">
          <Icon name="evidence" />
          {item.evidence?.length ? (
            <>
              <span>Evidence</span>
              {item.evidence.map((ref) => (
                <button
                  type="button"
                  key={ref}
                  className="text-link"
                  title={ref}
                  onClick={() => show(ref)}
                >
                  {names[ref] ?? ref}
                </button>
              ))}
            </>
          ) : (
            'No local evidence'
          )}
        </p>
      ) : null}
    </div>
  );
}

function TopicDetail({
  topic,
  matchedIds,
  library,
  offset,
  local,
  query,
  edit,
}: {
  topic: ExperienceDetail;
  matchedIds: string[];
  library: string;
  offset: number;
  local: boolean;
  query: string;
  edit?: (target: Target) => void;
}): React.JSX.Element {
  const [matchesOnly, setMatchesOnly] = useState(false);
  const [recent, setRecent] = useState(false);
  const [material, setMaterial] = useState<string>();
  const matches = new Set(matchedIds);
  const canFilter = !!query && matches.size > 0;
  const findings = recent
    ? [...topic.observations].sort(
        (a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt),
      )
    : topic.observations;
  return (
    <>
      <header className="memory-topic-heading">
        <div>
          <h2>
            <Highlight text={topic.topic} query={query} />
          </h2>
          {topic.keywords?.map((keyword) => (
            <span key={keyword} className="memory-alias">
              <Highlight text={keyword} query={query} />
            </span>
          ))}
        </div>
        {edit ? (
          <button
            className="quiet-button"
            onClick={() => edit({ kind: 'topic', topic })}
          >
            <Icon name="edit" />
            Edit topic
          </button>
        ) : null}
      </header>
      <section aria-label="Findings">
        <div className="memory-section-title">
          <div className="memory-finding-heading">
            <h3>Findings</h3>
            <select
              aria-label="Sort findings"
              className="memory-sort"
              value={recent ? 'recent' : 'original'}
              onChange={(event) => setRecent(event.target.value === 'recent')}
            >
              <option value="original">Original order</option>
              <option value="recent">Recently updated</option>
            </select>
            {canFilter ? (
              <label>
                <input
                  type="checkbox"
                  checked={matchesOnly}
                  onChange={(event) => setMatchesOnly(event.target.checked)}
                />
                Matches only ({matches.size})
              </label>
            ) : null}
          </div>
          {edit ? (
            <button
              className="memory-action"
              onClick={() => edit({ kind: 'finding', topic })}
            >
              <Icon name="add" />
              Add finding
            </button>
          ) : null}
        </div>
        <ol className="memory-findings">
          {findings.map((item, index) =>
            canFilter && matchesOnly && !matches.has(item.id) ? null : (
              <li key={item.id}>
                <span className="memory-number">
                  {String(index + 1).padStart(2, '0')}
                </span>
                <FindingText
                  item={item}
                  query={query}
                  names={topic.materialNames}
                  show={local ? setMaterial : undefined}
                />
                {edit ? (
                  <button
                    className="memory-action"
                    aria-label={`Edit finding ${index + 1}`}
                    onClick={() => edit({ kind: 'finding', topic, item })}
                  >
                    <Icon name="edit" />
                    Edit
                  </button>
                ) : null}
              </li>
            ),
          )}
        </ol>
      </section>
      <section aria-label="Related topics" className="memory-related">
        <div className="memory-section-title">
          <h3>Related topics</h3>
          {edit ? (
            <button
              className="memory-action"
              onClick={() => edit({ kind: 'link', topic })}
            >
              <Icon name="add" />
              Add link
            </button>
          ) : null}
        </div>
        {topic.relations.length ? (
          <h4 className="memory-direction">Outgoing</h4>
        ) : null}
        {topic.relations.map((link) => (
          <div key={link.to} className="memory-link">
            <div>
              <a href={memoryRoute(library, link.to, query, offset)}>
                <Icon name="arrow" />
                {link.topic}
              </a>
              <p>{link.reason}</p>
            </div>
            {edit ? (
              <button
                className="memory-action"
                aria-label={`Edit link to ${link.topic}`}
                onClick={() => edit({ kind: 'link', topic, link })}
              >
                <Icon name="edit" />
                Edit
              </button>
            ) : null}
          </div>
        ))}
        {topic.incoming.length ? (
          <h4 className="memory-direction">Incoming</h4>
        ) : null}
        {topic.incoming.map((link) => (
          <div key={link.sourceId} className="memory-link">
            <div>
              <a href={memoryRoute(library, link.sourceId, query, offset)}>
                <Icon name="arrow" />
                {link.topic}
              </a>
              <p>{link.reason}</p>
            </div>
            {edit ? (
              <a
                className="memory-action"
                href={memoryRoute(library, link.sourceId, query, offset)}
              >
                Edit at source
              </a>
            ) : null}
          </div>
        ))}
        {!topic.incoming.length && !topic.relations.length ? (
          <p className="muted">No linked topics.</p>
        ) : null}
      </section>
      {material ? (
        <Material
          library={library}
          reference={material}
          close={() => setMaterial(undefined)}
        />
      ) : null}
    </>
  );
}

export default function Library(): React.JSX.Element {
  const { search = '', offset = 0, topic, library = 'default' } = useRoute();
  const [target, setTarget] = useState<(Target & { library: string }) | null>(
    null,
  );
  const openEditor = (item: Target): void => setTarget({ ...item, library });
  const [notice, setNotice] = useState('');
  const query = search.trim();
  const result = useMemory(
    { library, q: query, selected: topic, offset },
    !target,
  );
  const { data, error, loading, refresh } = result;
  const expired = useCorrectPageOffset(offset, data?.matches, memoryPageSize);
  const clear = () =>
    replaceRouteSelection({ search: undefined, offset: 0, topic: undefined });
  function saved(id: string): void {
    const created = target?.kind === 'create';
    setTarget(null);
    setNotice(id);
    replaceRouteSelection({
      topic: id,
      library: target?.library,
      ...(created ? { search: undefined, offset: 0 } : {}),
    });
    refresh();
  }
  return (
    <div className="page-stack memory-page">
      <header className="memory-heading">
        <div>
          <h1>Memory</h1>
          <label className="memory-library">
            Library
            <select
              aria-label="Memory library"
              value={library}
              onChange={(event) => {
                setNotice('');
                window.location.hash = memoryRoute(event.target.value);
              }}
            >
              {[...new Set([...(data?.libraries ?? ['default']), library])].map(
                (name) => (
                  <option value={name} key={name}>
                    {name}
                  </option>
                ),
              )}
            </select>
          </label>
          {data ? (
            <span>
              {plural(data.total, 'topic')} · {plural(data.findings, 'finding')}
              {!data.writable ? ' · Read only' : ''}
            </span>
          ) : null}
        </div>
        <div className="actions">
          {notice && data?.detail?.id === notice && !error ? (
            <span role="status" className="memory-saved">
              <Icon name="check" />
              Saved
            </span>
          ) : null}
          <button
            className="quiet-button"
            onClick={() => {
              setNotice('');
              refresh();
            }}
          >
            <Icon name="refresh" />
            Refresh
          </button>
          {data?.writable ? (
            <button
              className="memory-primary"
              onClick={() => openEditor({ kind: 'create' })}
            >
              <Icon name="add" />
              New topic
            </button>
          ) : null}
        </div>
      </header>
      <QueryError error={error} refresh={refresh} />
      <div
        className={`memory-browser ${topic && data?.detail ? 'has-selection' : ''}`}
        onClick={(event) => {
          if ((event.target as Element).closest('a,button')) setNotice('');
        }}
      >
        <nav aria-label="Memory topics" className="memory-topics">
          <div className="memory-search">
            <Icon name="search" />
            <Input
              type="search"
              aria-label="Search topics and findings"
              placeholder="Search topics and findings"
              maxLength={512}
              value={search}
              onChange={(event) => {
                setNotice('');
                replaceRouteSelection({
                  search: event.target.value,
                  offset: 0,
                  topic: undefined,
                });
              }}
            />
          </div>
          {query && data ? (
            <div className="memory-match-count">
              <span>{plural(data.matches, 'matching topic')}</span>
              <button className="memory-action" onClick={clear}>
                Clear search
              </button>
            </div>
          ) : null}
          {loading || expired ? (
            <p role="status" className="empty-state">
              Loading topics…
            </p>
          ) : null}
          {data && !expired ? (
            <>
              <div className="memory-topic-list">
                {data.items.map((item) => (
                  <a
                    key={item.id}
                    className="memory-topic-row"
                    aria-current={
                      data.detail?.id === item.id ? 'true' : undefined
                    }
                    href={memoryRoute(library, item.id, search, offset)}
                  >
                    <div>
                      <strong>
                        <Highlight text={item.topic} query={query} />
                      </strong>
                      <small>{plural(item.count, 'finding')}</small>
                    </div>
                    <p>
                      <Highlight
                        text={
                          query
                            ? item.summary
                            : item.summary.replace(/^[0-9]+ findings? · /, '')
                        }
                        query={query}
                      />
                    </p>
                  </a>
                ))}
                {!data.items.length ? (
                  <div className="empty-state">
                    <h2>{query ? 'No matching topics' : 'No topics yet'}</h2>
                    <p>
                      {query
                        ? 'Try a topic name, alias, finding or advice.'
                        : data.writable
                          ? 'Choose New topic to add the first finding.'
                          : 'This project has no saved findings.'}
                    </p>
                  </div>
                ) : null}
              </div>
              {offset > 0 || data.nextOffset !== null ? (
                <Pagination
                  pageSize={memoryPageSize}
                  page={{
                    items: data.items,
                    total: data.matches,
                    nextOffset: data.nextOffset,
                  }}
                  offset={offset}
                  setOffset={(value) =>
                    replaceRouteSelection({ offset: value, topic: undefined })
                  }
                />
              ) : null}
            </>
          ) : null}
        </nav>
        <article className="memory-detail">
          {data?.detail ? (
            <>
              <a
                className="memory-back"
                href={memoryRoute(library, undefined, search, offset)}
              >
                <Icon name="arrow" />
                All topics
              </a>
              {topic && !data.items.some((item) => item.id === topic) ? (
                <div className="memory-outside">
                  This topic is outside the current results.{' '}
                  <a className="text-link" href={memoryRoute(library)}>
                    Browse all
                  </a>
                </div>
              ) : null}
              <TopicDetail
                key={JSON.stringify([library, data.detail.id, query])}
                matchedIds={data.matchedIds}
                library={library}
                offset={offset}
                local={data.writable}
                topic={data.detail}
                query={query}
                edit={data.writable && !error ? openEditor : undefined}
              />
            </>
          ) : data && topic && !expired ? (
            <div className="empty-state">
              <h2>Topic not found</h2>
              <p>Choose another topic from the list.</p>
            </div>
          ) : null}
        </article>
      </div>
      {target ? (
        <Editor
          target={target}
          library={target.library}
          onClose={() => {
            setTarget(null);
            refresh();
          }}
          onSaved={saved}
        />
      ) : null}
    </div>
  );
}
