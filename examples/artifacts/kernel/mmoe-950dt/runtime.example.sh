#!/usr/bin/env bash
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
