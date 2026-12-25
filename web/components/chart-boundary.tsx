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

import React, { Component, type ReactNode } from 'react';

/** A chart failure must not hide recorded details or navigation. */
export class ChartBoundary extends Component<
  { children: ReactNode },
  { failed: boolean; attempt: number }
> {
  state = { failed: false, attempt: 0 };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  render(): ReactNode {
    if (this.state.failed) {
      return (
        <section className="error-notice" role="alert">
          <div>
            <h2>Chart unavailable</h2>
            <p>
              The chart could not be displayed. Recorded details and navigation
              remain available.
            </p>
          </div>
          <div className="actions">
            <button
              className="quiet-button"
              onClick={() =>
                this.setState(({ attempt }) => ({
                  failed: false,
                  attempt: attempt + 1,
                }))
              }
            >
              Retry chart
            </button>
            <button
              className="quiet-button"
              onClick={() => window.location.reload()}
            >
              Reload page
            </button>
          </div>
        </section>
      );
    }
    return (
      <React.Fragment key={this.state.attempt}>
        {this.props.children}
      </React.Fragment>
    );
  }
}
