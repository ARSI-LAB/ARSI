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

import {
  useEffect,
  useRef,
  useState,
  type RefObject,
  type Dispatch,
  type SetStateAction,
} from 'react';

export function useResponsiveSidebar(): {
  narrow: boolean;
  sidebarOpen: boolean;
  sidebar: RefObject<HTMLElement | null>;
  toggle: RefObject<HTMLButtonElement | null>;
  closeNavigation: () => void;
  setSidebarOpen: Dispatch<SetStateAction<boolean>>;
} {
  const [narrow, setNarrow] = useState(() => window.innerWidth <= 760);
  const [sidebarOpen, setSidebarOpen] = useState(() => window.innerWidth > 760);
  const sidebar = useRef<HTMLElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const closeNavigation = (): void => {
    setSidebarOpen(false);
    requestAnimationFrame(() => toggle.current?.focus());
  };
  useEffect(() => {
    const media = window.matchMedia('(max-width: 760px)');
    const update = (): void => {
      setNarrow(media.matches);
      setSidebarOpen(!media.matches);
    };
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  useEffect(() => {
    if (!narrow || !sidebarOpen) return;
    sidebar.current?.querySelector<HTMLButtonElement>('button')?.focus();
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = overflow;
    };
  }, [narrow, sidebarOpen]);
  return {
    narrow,
    sidebarOpen,
    sidebar,
    toggle,
    closeNavigation,
    setSidebarOpen,
  };
}
