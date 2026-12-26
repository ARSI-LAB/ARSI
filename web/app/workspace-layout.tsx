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

import { QueryError } from '../components/observation-feedback';
import { usePolling } from '../hooks/use-polling';
import { useResponsiveSidebar } from '../hooks/use-responsive-sidebar';
import { useRevealSelection } from '../hooks/use-reveal-selection';
import {
  connectionSnapshot,
  subscribeConnection,
  retryConnection,
} from '../api/connection-state';
import React, { useSyncExternalStore } from 'react';
import { readObservationSource } from '../api/observation-client';
import ARsiLogo from '../../docs/users/assets/arsi-logo.png';
import { useRoute } from './use-route';
import { route } from './routing';
import { viewRoute } from './view-memory';

export function WorkspaceLayout({
  children,
  routeKey,
  isList,
}: {
  children: React.ReactNode;
  routeKey: string;
  isList: boolean;
}): React.JSX.Element {
  const navigation = useRoute();
  const memory = navigation.view === 'memory';
  const disconnected = useSyncExternalStore(
    subscribeConnection,
    connectionSnapshot,
  );
  const {
    narrow,
    sidebarOpen,
    sidebar,
    toggle,
    closeNavigation,
    setSidebarOpen,
  } = useResponsiveSidebar();
  const main = useRevealSelection(routeKey, { focus: true });
  const {
    data: source,
    error: sourceError,
    refresh: retrySource,
  } = usePolling('source', readObservationSource, null, null, 0);
  return (
    <div className={`studio-shell ${sidebarOpen ? '' : 'sidebar-collapsed'}`}>
      <a
        className="skip-link"
        href="#main"
        onClick={(event) => {
          event.preventDefault();
          main.current?.focus();
        }}
      >
        Skip to content
      </a>
      <aside
        ref={sidebar}
        role={narrow && sidebarOpen ? 'dialog' : undefined}
        aria-modal={narrow && sidebarOpen ? true : undefined}
        aria-label="Workspace navigation"
        onKeyDown={(event) => {
          if (!narrow) return;
          if (event.key === 'Escape') {
            event.preventDefault();
            closeNavigation();
          }
          if (event.key === 'Tab') {
            const items =
              sidebar.current?.querySelectorAll<HTMLElement>('button, a[href]');
            const first = items?.[0],
              last = items?.[items.length - 1];
            if (event.shiftKey && document.activeElement === first) {
              event.preventDefault();
              last?.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
              event.preventDefault();
              first?.focus();
            }
          }
        }}
        onClick={(event) => {
          if (narrow && (event.target as HTMLElement).closest('a'))
            setSidebarOpen(false);
        }}
        id="workspace-navigation"
        className={`studio-sidebar ${sidebarOpen ? 'is-open' : ''}`}
      >
        {narrow ? (
          <button
            className="studio-sidebar-close quiet-button"
            aria-label="Close sidebar"
            onClick={closeNavigation}
          >
            ×
          </button>
        ) : null}
        <a href="#" className="studio-brand">
          <img src={ARsiLogo} className="brand-mark" alt="arsi" />
        </a>
        <nav className="studio-nav" aria-label="Workspace">
          <span className="nav-caption">Workspace</span>
          <a
            href="#"
            className={isList ? 'active' : undefined}
            aria-current={isList ? 'page' : undefined}
          >
            Experiments
          </a>
          <a
            href={route(null, 'memory')}
            className={memory ? 'active' : undefined}
            aria-current={memory ? 'page' : undefined}
          >
            Memory
          </a>
          {source?.tracerUrl ? (
            <a
              href={source.tracerUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              Open Tracer ↗
            </a>
          ) : null}
        </nav>
        {navigation.id ? (
          <nav
            className="studio-nav experiment-sidebar-nav"
            aria-label="Current experiment"
          >
            <span className="nav-caption">Experiment analysis</span>
            {(
              [
                ['overview', 'Overview'],
                ['results', 'Performance & results'],
                ['candidates', 'Candidates'],
                ['measurements', 'Measurements'],
                ['evolution', 'Reflection & Memory'],
                ['watchdog', 'Watchdog'],
                ['calls', 'Call history'],
                ['policy', 'Policy'],
                ['recipe', 'Recipe'],
              ] as const
            ).map(([view, label]) => (
              <a
                key={view}
                href={viewRoute(navigation.id!, view)}
                aria-current={navigation.view === view ? 'page' : undefined}
                className={navigation.view === view ? 'active' : undefined}
              >
                {label}
              </a>
            ))}
          </nav>
        ) : null}
        <div className="studio-sidebar-footer">
          <span className="studio-record-dot" /> Recorded experiment data
          <p>ARSI · Experiment lab</p>
        </div>
      </aside>
      {sidebarOpen ? (
        <button
          className="studio-sidebar-scrim"
          aria-label="Close navigation"
          onClick={closeNavigation}
        />
      ) : null}
      <div className="studio-workspace" inert={narrow && sidebarOpen}>
        <header className="studio-topbar">
          <button
            ref={toggle}
            className="sidebar-toggle"
            aria-label={sidebarOpen ? 'Collapse sidebar' : 'Expand sidebar'}
            aria-expanded={sidebarOpen}
            aria-controls="workspace-navigation"
            onClick={() => setSidebarOpen((open) => !open)}
          >
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              aria-hidden="true"
            >
              <rect x="3" y="4" width="18" height="16" rx="2" />
              <path d="M9 4v16" />
            </svg>
          </button>
          <a
            href={memory ? route(null, 'memory') : '#'}
            className="breadcrumbs"
          >
            RSI / {memory ? 'Memory' : 'Experiments'}
          </a>
          <details className="workspace-source">
            <summary>Data source</summary>
            <code>
              {source?.directory ??
                (sourceError ? 'Unavailable' : 'Not provided')}
            </code>
            <QueryError
              error={sourceError}
              refresh={retrySource}
              retryLabel="Retry data source"
            />
          </details>
        </header>
        <main id="main" ref={main} tabIndex={-1} className="studio-main">
          {disconnected ? (
            <div className="error-notice connection-notice" role="alert">
              <span>Connection lost. Displayed data may be stale.</span>
              <button className="quiet-button" onClick={retryConnection}>
                Retry
              </button>
            </div>
          ) : null}
          {children}
        </main>
      </div>
    </div>
  );
}
