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

import { useEffect, useRef, type RefObject } from 'react';

/** Reveal the selected panel after React has committed the corresponding navigation. */
export function useRevealSelection(
  key: string | undefined,
  {
    focus = false,
    scroll,
    media,
    onChangeOnly = false,
  }: {
    focus?: boolean;
    scroll?: ScrollLogicalPosition;
    media?: string;
    onChangeOnly?: boolean;
  },
): RefObject<HTMLElement | null> {
  const panel = useRef<HTMLElement>(null);
  const previous = useRef(key);
  useEffect(() => {
    const changed = previous.current !== key;
    previous.current = key;
    if (
      !key ||
      (onChangeOnly && !changed) ||
      (media && !window.matchMedia(media).matches)
    )
      return;
    if (focus) panel.current?.focus({ preventScroll: !!scroll });
    if (scroll) panel.current?.scrollIntoView({ block: scroll });
  }, [key, focus, scroll, media, onChangeOnly]);
  return panel;
}
