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
import type {
  ExperienceDetail,
  Observation,
  MemoryEdit,
  Topic,
  TopicLink,
} from '../../../src/contracts/models/experience.js';
import { nonempty, memoryPageSize } from '../../../src/shared/experience.js';
import {
  reviewedEdit,
  saveMemory,
  ReviewRequired,
} from '../../api/memory-client';
import { useGuardedDialog } from '../../hooks/use-guarded-dialog';
import { QueryError, Pagination } from '../../components/observation-feedback';
import { useMemory } from './use-memory';
import { Icon } from './icons';
import { FindingFields, findingFromForm } from './finding-fields';

export type Target =
  | { kind: 'create' }
  | { kind: 'topic'; topic: ExperienceDetail }
  | { kind: 'finding'; topic: ExperienceDetail; item?: Observation }
  | { kind: 'link'; topic: ExperienceDetail; link?: TopicLink };

function topicFromForm(form: FormData, original?: Topic): Topic {
  const topic = nonempty(form.get('topic'), 'Topic').trim();
  const aliases = String(form.get('keywords') ?? '');
  if (original && aliases === original.keywords?.join(', '))
    return { topic, keywords: original.keywords };
  const keywords = aliases
    .split(/[,，\n]/)
    .map((word) => word.trim())
    .filter(Boolean);
  return {
    topic,
    ...(keywords.length ? { keywords: [...new Set(keywords)] } : {}),
  };
}

function change(
  library: string,
  target: Target,
  form: FormData,
  remove: boolean,
): MemoryEdit {
  if (target.kind === 'create')
    return {
      library,
      op: 'create',
      ...topicFromForm(form),
      first: findingFromForm(form),
    };
  const { id, topic, keywords } = target.topic;
  if (target.kind === 'topic') {
    const next = topicFromForm(form, target.topic);
    const after: Partial<Topic> = {};
    if (topic !== next.topic) after.topic = next.topic;
    if (JSON.stringify(keywords ?? []) !== JSON.stringify(next.keywords ?? []))
      after.keywords = next.keywords ?? [];
    if (!Object.keys(after).length) throw new Error('No changes to save.');
    return { library, op: 'topic', id, before: { topic, keywords }, after };
  }
  if (target.kind === 'link') {
    const link = target.link;
    if (remove && link)
      return { library, op: 'link', id, to: link.to, before: link.reason };
    const to = nonempty(form.get('to'), 'Linked topic');
    const reason = nonempty(form.get('reason'), 'Reason');
    return {
      library,
      op: 'link',
      id,
      to: link?.to ?? to,
      before: link?.reason,
      after: reason,
      ...(link && link.to !== to ? { newTo: to } : {}),
    };
  }
  if (!target.item)
    return { library, op: 'finding', id, after: findingFromForm(form) };
  const { updatedAt: _time, ...before } = target.item;
  if (remove) return { library, op: 'finding', id, before };
  const next = findingFromForm(form, before);
  const after = {
    ...(before.finding !== next.finding ? { finding: next.finding } : {}),
    ...(before.advice !== next.advice ? { advice: next.advice ?? null } : {}),
    ...(JSON.stringify(before.conditions) !== JSON.stringify(next.conditions)
      ? { conditions: next.conditions ?? null }
      : {}),
    ...(next.evidence ? { evidence: next.evidence } : {}),
  };
  if (!Object.keys(after).length) throw new Error('No changes to save.');
  return { library, op: 'finding', id, before, after };
}

function LinkTarget({
  topic,
  library,
  original,
}: {
  topic: ExperienceDetail;
  library: string;
  original?: TopicLink;
}): React.JSX.Element {
  const [q, setQ] = useState('');
  const [offset, setOffset] = useState(0);
  const { data, loading, error, refresh } = useMemory({
    q: q.trim(),
    library,
    offset,
  });
  const choices = data?.items.filter(
    (item) =>
      item.id !== topic.id &&
      !topic.relations.some((link) => link.to === item.id),
  );
  return (
    <>
      <label className="memory-field">
        Search topics
        <input
          type="search"
          maxLength={512}
          placeholder="Find a related topic"
          value={q}
          onChange={(event) => {
            setOffset(0);
            setQ(event.target.value);
          }}
        />
      </label>
      <QueryError error={error} refresh={refresh} />
      <label className="memory-field">
        Linked topic
        <select
          name="to"
          required
          defaultValue={original?.to ?? ''}
          key={q + '-' + offset}
        >
          {original ? (
            <option value={original.to}>{original.topic} (current)</option>
          ) : null}
          <option value="">
            {loading
              ? 'Searching…'
              : choices?.length
                ? 'Choose a topic'
                : 'No available topics'}
          </option>
          {choices?.map((item) => (
            <option value={item.id} key={item.id}>
              {item.topic}
            </option>
          ))}
        </select>
      </label>
      {data && (offset > 0 || data.nextOffset !== null) ? (
        <Pagination
          page={{
            items: data.items,
            total: data.matches,
            nextOffset: data.nextOffset,
          }}
          offset={offset}
          setOffset={setOffset}
          pageSize={memoryPageSize}
        />
      ) : null}
    </>
  );
}

function Latest({
  target,
  library,
  review,
  saving,
  onApply,
}: {
  target: Target;
  library: string;
  review: { existingId?: string; query?: string; remove: boolean };
  saving: boolean;
  onApply: (form: HTMLFormElement, latest: ExperienceDetail) => void;
}): React.JSX.Element {
  const { data, error, refresh, loading } = useMemory({
    library,
    q: review.query,
    selected: target.kind === 'create' ? review.existingId : target.topic.id,
  });
  const detail =
    review.query && !review.existingId && data?.detail?.topic !== review.query
      ? undefined
      : data?.detail;
  const itemId = target.kind === 'finding' ? target.item?.id : undefined;
  const observations =
    detail?.observations.filter((item) => !itemId || item.id === itemId) ?? [];
  const canApply =
    target.kind !== 'create' &&
    !!detail &&
    detail.id === target.topic.id &&
    (!itemId || observations.length > 0) &&
    (target.kind !== 'link' ||
      !target.link ||
      detail.relations.some((link) => link.to === target.link?.to));
  return (
    <div className="memory-latest">
      <QueryError error={error} refresh={refresh} />
      {detail ? (
        <>
          <strong>Latest saved content</strong>
          <p>
            {detail.topic} {detail.keywords?.join(' · ')}
          </p>
          {itemId && !observations.length ? (
            <p>This finding was removed or moved to another topic.</p>
          ) : null}
          {target.kind === 'finding' || target.kind === 'create'
            ? observations.map((item) => (
                <div key={item.id}>
                  <p>{item.finding}</p>
                  <small>
                    {item.id} · {new Date(item.updatedAt).toLocaleString()}
                  </small>
                  <small>
                    {Object.entries(item.conditions ?? {})
                      .map(
                        ([key, value]) =>
                          key +
                          ' = ' +
                          (typeof value === 'string'
                            ? value
                            : JSON.stringify(value)),
                      )
                      .join(' · ')}
                  </small>
                  {item.advice ? <p>{item.advice}</p> : null}
                  {item.evidence ? (
                    <p>
                      {item.evidence
                        .map((ref) => detail.materialNames[ref] ?? ref)
                        .join(', ')}
                    </p>
                  ) : null}
                </div>
              ))
            : null}
          {target.kind === 'link'
            ? detail.relations.map((link) => (
                <p key={link.to}>
                  {link.topic} · {link.reason}
                </p>
              ))
            : null}
          {canApply && itemId && !review.remove ? (
            <p>
              Only edited fields will be replaced. Conditions and evidence are
              each saved as a whole list.
            </p>
          ) : null}
          {canApply && !error && !loading ? (
            <button
              type="button"
              className={
                review.remove
                  ? 'memory-primary memory-danger'
                  : 'memory-primary'
              }
              disabled={saving}
              onClick={(event) => {
                const form = event.currentTarget.form;
                if (form && (review.remove || form.reportValidity()))
                  onApply(form, detail);
              }}
            >
              {review.remove
                ? 'Confirm removal of latest version'
                : 'Apply draft to latest version'}
            </button>
          ) : null}
        </>
      ) : data ? (
        target.kind === 'create' ? (
          'No exact match in these results. Check the library before retrying.'
        ) : (
          'This topic no longer exists.'
        )
      ) : (
        'Loading the latest topic…'
      )}
    </div>
  );
}

export function Editor({
  target,
  library,
  onClose,
  onSaved,
}: {
  target: Target;
  library: string;
  onClose: () => void;
  onSaved: (id: string) => void;
}): React.JSX.Element {
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState('');
  const [review, setReview] = useState<{
    existingId?: string;
    query?: string;
    remove: boolean;
    attempt: number;
  }>();
  const [confirm, setConfirm] = useState<'remove' | 'discard' | null>(null);
  const dialog = useGuardedDialog(dirty, saving, onClose);
  const topic = target.kind === 'create' ? undefined : target.topic;
  const item = target.kind === 'finding' ? target.item : undefined;
  const linked = target.kind === 'link' && target.link;
  const title =
    target.kind === 'create'
      ? 'New topic'
      : target.kind === 'topic'
        ? 'Edit topic'
        : target.kind === 'finding'
          ? item
            ? 'Edit finding'
            : 'Add finding'
          : linked
            ? 'Edit link'
            : 'Add link';
  const remove =
    item && target.kind === 'finding' && target.topic.observations.length > 1
      ? 'finding'
      : linked
        ? 'link'
        : null;
  function cancel(): void {
    if (saving) return;
    if (confirm) setConfirm(null);
    else if (dirty) setConfirm('discard');
    else onClose();
  }
  async function submit(
    form: HTMLFormElement,
    latest?: ExperienceDetail,
  ): Promise<void> {
    if (saving || (review && !latest)) return;
    const removing = review?.remove ?? confirm === 'remove';
    setFailure('');
    try {
      const edit = change(library, target, new FormData(form), removing);
      setSaving(true);
      const id = await saveMemory(latest ? reviewedEdit(edit, latest) : edit);
      onSaved(id);
    } catch (error) {
      setSaving(false);
      setConfirm(null);
      setFailure(error instanceof Error ? error.message : String(error));
      if (error instanceof ReviewRequired)
        setReview({
          attempt: (review?.attempt ?? 0) + 1,
          remove: removing,
          existingId: error.existingId,
          query:
            target.kind === 'create'
              ? String(new FormData(form).get('topic') ?? '').trim()
              : undefined,
        });
    }
  }
  const keepEditing = (): void => {
    setConfirm(null);
    if (review?.remove) setReview({ ...review, remove: false });
  };
  const changed = (): void => {
    if (target.kind === 'create' && review) {
      setReview(undefined);
      setFailure('');
    }
    setDirty(true);
    keepEditing();
  };
  return (
    <dialog
      ref={dialog}
      className="memory-editor"
      aria-labelledby="memory-edit-title"
      onCancel={(event) => {
        event.preventDefault();
        cancel();
      }}
    >
      <form
        onChange={changed}
        onSubmit={(event) => {
          event.preventDefault();
          if (confirm === 'discard') return;
          void submit(event.currentTarget);
        }}
      >
        <header>
          <div>
            <h2 id="memory-edit-title">{title}</h2>
            {topic ? (
              <p>
                {topic.topic}
                {item ? ' · ' + item.id : ''}
              </p>
            ) : null}
          </div>
          <button
            className="memory-icon-button"
            type="button"
            aria-label="Close editor"
            onClick={cancel}
            disabled={saving}
          >
            <Icon name="close" />
          </button>
        </header>
        <div className="memory-editor-body">
          <fieldset className="memory-form-fields" disabled={saving}>
            {target.kind === 'topic' || target.kind === 'create' ? (
              <>
                <label className="memory-field">
                  Topic name
                  <input
                    name="topic"
                    required
                    defaultValue={topic?.topic}
                    placeholder="A short, specific topic"
                  />
                </label>
                <label className="memory-field">
                  Aliases
                  <input
                    name="keywords"
                    defaultValue={topic?.keywords?.join(', ')}
                    placeholder="Separate aliases with commas"
                  />
                </label>
              </>
            ) : null}
            {target.kind === 'finding' || target.kind === 'create' ? (
              <FindingFields
                item={item}
                names={topic?.materialNames}
                onChange={changed}
              />
            ) : null}
            {target.kind === 'link' ? (
              <>
                <LinkTarget
                  topic={target.topic}
                  library={library}
                  original={target.link}
                />
                <label className="memory-field">
                  Reason
                  <textarea
                    required
                    name="reason"
                    rows={3}
                    defaultValue={target.link?.reason}
                    placeholder="Why should these topics be read together?"
                  />
                </label>
              </>
            ) : null}
          </fieldset>
        </div>
        {failure ? (
          <div className="memory-failure" role="alert">
            {failure}
            {review ? (
              <Latest
                key={review.attempt}
                target={target}
                library={library}
                review={review}
                saving={saving}
                onApply={(form, latest) => void submit(form, latest)}
              />
            ) : null}
          </div>
        ) : null}
        <footer>
          {confirm ? (
            <>
              <span>
                {confirm === 'discard'
                  ? 'Discard unsaved changes?'
                  : remove === 'link'
                    ? 'Remove this link? Both topics will remain.'
                    : 'Remove finding ' +
                      item?.id +
                      ' and detach its evidence?'}
              </span>
              <button
                type="button"
                className="quiet-button"
                onClick={keepEditing}
              >
                Keep editing
              </button>
              {confirm === 'discard' ? (
                <button
                  type="button"
                  className="memory-primary memory-danger"
                  onClick={onClose}
                >
                  Discard
                </button>
              ) : (
                <button
                  type="submit"
                  className="memory-primary memory-danger"
                  formNoValidate
                  disabled={saving}
                >
                  Confirm removal
                </button>
              )}
            </>
          ) : (
            <>
              {review?.remove ? (
                <button
                  type="button"
                  className="quiet-button"
                  disabled={saving}
                  onClick={keepEditing}
                >
                  Keep editing
                </button>
              ) : remove && !review ? (
                <button
                  type="button"
                  className="memory-action memory-remove"
                  disabled={saving}
                  onClick={() => setConfirm('remove')}
                >
                  Remove {remove}
                </button>
              ) : null}
              <button
                className="quiet-button"
                type="button"
                disabled={saving}
                onClick={cancel}
              >
                {review ? 'Close and refresh' : 'Cancel'}
              </button>
              {!review ? (
                <button
                  className="memory-primary"
                  type="submit"
                  disabled={saving}
                >
                  {saving
                    ? 'Saving…'
                    : target.kind === 'create'
                      ? 'Create topic'
                      : 'Save changes'}
                </button>
              ) : null}
            </>
          )}
        </footer>
      </form>
    </dialog>
  );
}
