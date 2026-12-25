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

import { packages, jiuwenMarketplace } from './packages.js';

import type { Installation } from '../adapter.js';
export const profile: Installation = {
  manifest: {
    group: 'packages',
    file: 'manifest.json',
    compatible: (a, b) => a.id === b.id && a.package_type === b.package_type,
  },
  registeredOnly: ['packages'],
  home: '.jiuwenswarm',
  env: 'JIUWENSWARM_DATA_DIR',
  base: { env: 'JIUWENSWARM_HOME', directory: '.jiuwenswarm' },
  registries: { [jiuwenMarketplace]: packages },
  directories: {
    skills: 'agent/workspace/skills',
    packages: 'agent/workspace/plugins/plugin_packages/built_in',
  },
  files: {},
};
