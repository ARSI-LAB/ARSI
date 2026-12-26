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

import { defineConfig } from 'vite';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';

const licenseFile = 'third-party-licenses.txt';

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  plugins: [
    tailwindcss(),
    {
      name: 'arsi-dashboard-licenses',
      apply: 'build',
      // Vite's license report covers dependencies but skips locally adapted components.
      generateBundle: {
        order: 'post',
        async handler(_, bundle) {
          const report = bundle[licenseFile];
          if (report?.type !== 'asset' || typeof report.source !== 'string') {
            this.error(`Missing Vite license report: ${licenseFile}`);
          }
          const notice = await readFile(
            new URL(
              '../Third_Party_Open_Source_Software_Notice.md',
              import.meta.url,
            ),
            'utf8',
          );
          report.source += `\n${notice}`;
        },
      },
      transformIndexHtml() {
        return [{ tag: 'link', attrs: { rel: 'license', href: licenseFile } }];
      },
    },
  ],
  resolve: { dedupe: ['react', 'react-dom'] },
  esbuild: { jsx: 'automatic' },
  build: {
    outDir: '../dist/src/entries/web/public',
    license: { fileName: licenseFile },
    emptyOutDir: false,
    target: 'es2022',
  },
  server: {
    host: '127.0.0.1',
    proxy: {
      '/api': {
        target: process.env.RSI_WEB_API_URL || 'http://127.0.0.1:4317',
        changeOrigin: true,
        configure(proxy) {
          proxy.on('proxyReq', (request) => {
            request.setHeader(
              'origin',
              process.env.RSI_WEB_API_URL || 'http://127.0.0.1:4317',
            );
          });
        },
      },
    },
  },
});
