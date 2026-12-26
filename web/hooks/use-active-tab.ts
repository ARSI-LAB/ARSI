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

import { useLayoutEffect, useRef, type RefObject } from 'react';

/** Reveal the active tab horizontally without changing the document scroll or focus. */
export function useActiveTab(
  view: string,
): RefObject<HTMLAnchorElement | null> {
  const activeTab = useRef<HTMLAnchorElement>(null);
  useLayoutEffect(() => {
    const link = activeTab.current;
    const bar = link?.parentElement;
    if (!link || !bar) return;
    const reveal = (): void => {
      if (bar.scrollWidth <= bar.clientWidth) return;
      const tab = link.getBoundingClientRect();
      const bounds = bar.getBoundingClientRect();
      if (tab.left < bounds.left) bar.scrollLeft += tab.left - bounds.left;
      else if (tab.right > bounds.right)
        bar.scrollLeft += tab.right - bounds.right;
    };
    reveal();
    const resize = new ResizeObserver(reveal);
    resize.observe(bar);
    return () => resize.disconnect();
  }, [view]);
  return activeTab;
}
