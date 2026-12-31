#!/bin/sh
# Copyright 2026 Huawei Technologies Co., Ltd.
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

set -eu
cache="$PWD/.scratch/ut-cache"
tools=$(mktemp -d)
trap 'rm -rf -- "$tools"' EXIT
export COREPACK_HOME="$cache/corepack"
export XDG_CACHE_HOME="$cache/metadata"
export pnpm_config_store_dir="$cache/store"
export pnpm_config_registry=https://repo.huaweicloud.com/repository/npm/
export pnpm_config_fetch_timeout=180000
export pnpm_config_network_concurrency=32
export npm_config_audit=false npm_config_fund=false
mkdir -p "$cache/downloads" "$HOME" "$tools/node"

# Recheck downloads on a cache hit before extracting them as an unprivileged user.
fetch_checked() {
  file="$cache/downloads/$(basename "$1")"
  if [ ! -f "$file" ] || ! echo "$2  $file" | sha256sum --check --status -; then
    curl -fsSL --retry 2 --connect-timeout 15 --max-time 150 "$1" -o "$file"
  fi
  echo "$2  $file" | sha256sum --check -
}

fetch_checked https://mirrors.huaweicloud.com/nodejs/v24.22.1/node-v24.22.1-linux-x64.tar.xz \
  6c172a9ab6718f7b801fb5a7bd486af2ee5e32758086a04b84fcce2aa77095e6
fetch_checked https://repo.huaweicloud.com/debian/pool/main/r/rust-ripgrep/ripgrep_14.1.1-1+b4_amd64.deb \
  7e0c32510c264c31335fe3b9ae37ab76dcd22f7d1627a0a08518a5bf28b17ac2

tar -xJf "$cache/downloads/node-v24.22.1-linux-x64.tar.xz" --no-same-owner --strip-components=1 -C "$tools/node"
dpkg-deb -x "$cache/downloads/ripgrep_14.1.1-1+b4_amd64.deb" "$tools/rg"
export PATH="$tools/node/bin:$tools/rg/usr/bin:$PATH"
corepack enable pnpm
node --version
pnpm --version
rg --version

pnpm install --frozen-lockfile --prefer-offline --package-import-method=copy --store-dir "$cache/store"
node scripts/run-related.mjs
