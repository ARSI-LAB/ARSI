#!/usr/bin/env bash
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

set -eo pipefail

# The optional site file supplies CANN, model configuration and paths for this host.
if [[ -n ${MMOE_RUNTIME_ENV:-} ]]; then
  source "$MMOE_RUNTIME_ENV"
fi

export OPENCODE_DISABLE_AUTOUPDATE="${OPENCODE_DISABLE_AUTOUPDATE:-1}"
export PYTHONDONTWRITEBYTECODE="${PYTHONDONTWRITEBYTECODE:-1}"
# Keep builds and caches in the working directory selected by rerun.sh.
export ASCENDC_WORKDIR="${ASCENDC_WORKDIR:-"$PWD/.rsi/ascendc-build"}"
export TRITON_CACHE_DIR="${TRITON_CACHE_DIR:-"$PWD/.rsi/triton-cache"}"

if [[ ${1:-} == @python ]]; then
  shift
  exec "${MMOE_PYTHON:-python3}" "$@"
fi
exec "$@"
