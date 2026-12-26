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

set -euo pipefail
umask 077

die() { printf '%s\n' "$*" >&2; exit 1; }
usage() {
  echo 'Usage: rerun.sh [--prepare-only|--run-prepared] {embedding|relu} PREVIOUS_WORKSPACE NEW_WORKSPACE [RUNTIME_SH]'
  echo 'The kit runtime.example.sh is the default. Set MMOE_RUNTIME_ENV to your site environment file.'
  echo 'Use the build under kit/cli, or set ARSI_CHECKOUT to a built checkout at the recorded commit.'
}

mode=prepare-and-run
case ${1:-} in
  --help|-h) usage; exit 0 ;;
  --prepare-only|--run-prepared) mode=$1; shift ;;
esac
[[ $# == 3 || $# == 4 ]] || { usage >&2; exit 2; }
kernel=$1
case $kernel in
  embedding) task_id=_ngo_embedding_concat_kernel ;;
  relu) task_id=_ngo_relu_kernel ;;
  *) die "Unknown kernel: $kernel" ;;
esac

resolve_path() {
  python3 - "$@" <<'PY'
from pathlib import Path
import sys

mode, path = sys.argv[1:]
if not path:
    sys.exit('Expected a nonempty path')
print(Path(path).resolve(strict=mode == 'existing'))
PY
}

launcher=$(resolve_path existing "${BASH_SOURCE[0]}")
kit=$(dirname -- "$launcher")
previous=$(resolve_path existing "$2")
[[ ! -L $3 ]] || die "Use the physical destination path: $3"
workspace=$(resolve_path allow-missing "$3")
runtime=$(resolve_path existing "${4:-"$kit/runtime.example.sh"}")
recipe="$kit/$kernel.recipe.yaml"
state="$workspace/.rsi"
[[ -d $previous && -d $(dirname -- "$workspace") ]] || die 'Both the previous workspace and destination parent must exist'
[[ $workspace != "$previous" && $workspace != "$previous/"* && $workspace != "$kit" && $workspace != "$kit/"* ]] || die 'Choose a destination outside the previous workspace and the kit'
[[ -x $runtime && -r $recipe && -r $kit/plugin/index.mjs && -r $kit/cannbot-skills-commit.txt && -r $kit/cannbot-skills/rsi-skill-index.json && -r $kit/cannbot-catalog/SKILL.md ]] || die 'Missing runtime or kit inputs'

if [[ $mode != --run-prepared ]]; then
  for entry in baseline/input.py task/problem.py task/replay.py task/task.json target.yaml; do
    [[ -f $previous/$entry ]] || die "Missing workspace file: $previous/$entry"
  done
  recorded=$(resolve_path existing "$previous/recorded-inputs")
  frozen=$(resolve_path existing "$previous/.rsi/frozen")
  [[ ! -e $previous/task/records && ! -L $previous/task/records ]] || die 'Use a prepared workspace with frozen recordings outside task/'

  # Both the baseline and replay use the original absolute recording paths.
  python3 - "$previous" "$task_id" <<'PY'
import ast
import json
from pathlib import Path
import sys

root = Path(sys.argv[1])
if json.loads((root / 'task/task.json').read_bytes())['id'] != sys.argv[2]:
    sys.exit('Selected kernel does not match the historical task')
problem = ast.parse((root / 'task/problem.py').read_bytes())
record_paths = [Path(ast.literal_eval(node.value)) for node in problem.body
                if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == '_DATA_DIR' for t in node.targets)]
frozen = (root / '.rsi/frozen/task/records').resolve(strict=True)
if len(record_paths) != 1 or not record_paths[0].is_absolute() or record_paths[0].resolve(strict=True) != frozen:
    sys.exit('Historical task points outside its frozen recordings')
if not (frozen / 'ascendc_invocations.json').is_file() or not (frozen / 'output_init.pt').is_file():
    sys.exit('Frozen invocation manifest or initial output is missing')
PY

  mkdir -- "$workspace" || die "A fresh workspace is required: $workspace"
  mkdir -- "$state"
  cp -RL -- "$previous"/{baseline,task,target.yaml} "$workspace/"
  cp -R -- "$kit"/{cannbot-catalog,hardware-context.md} "$workspace/"
  cp -- "$kit"/{arsi-commit.txt,cannbot-skills-commit.txt} "$state/"
  cp -- "$recipe" "$workspace/recipe.yaml"
  ln -s -- "$recorded" "$workspace/recorded-inputs"
  ln -s -- "$frozen" "$state/frozen"
  printf '%s\n' "mmoe-$kernel-$(date -u +%Y%m%d%H%M%S)-$$" > "$state/rerun-id"
  printf '%s\n' "$previous" > "$state/rerun-source"
  if [[ $mode == --prepare-only ]]; then
    printf 'Prepared %s. Use --run-prepared with the same arguments to start.\n' "$workspace"
    exit 0
  fi
fi

[[ -f $state/rerun-source && $(cat -- "$state/rerun-source") == "$previous" && -s $state/rerun-id ]] || die "No matching prepared workspace: $workspace"
cmp -- "$recipe" "$workspace/recipe.yaml" || die 'Prepared recipe differs from the kit'
cmp -- "$kit/arsi-commit.txt" "$state/arsi-commit.txt"
cmp -- "$kit/cannbot-skills-commit.txt" "$state/cannbot-skills-commit.txt"
cmp -- "$kit/hardware-context.md" "$workspace/hardware-context.md"
diff -qr -- "$kit/cannbot-catalog" "$workspace/cannbot-catalog"

checkout="$kit/cli"
if [[ -n ${ARSI_CHECKOUT:-} ]]; then
  checkout=$(resolve_path existing "$ARSI_CHECKOUT")
  [[ $(git -C "$checkout" rev-parse HEAD) == "$(cat -- "$kit/arsi-commit.txt")" ]] || die 'The RSI checkout and kit revisions differ'
fi
cli="$checkout/dist/src/entries/cli/main.js"
[[ -r $cli ]] || die 'Supply the pinned build in kit/cli or set ARSI_CHECKOUT to the built checkout'

runtime_base=$(dirname -- "$(dirname -- "$runtime")")
device_lock=$(resolve_path allow-missing "${MMOE_DEVICE_LOCK:-"$runtime_base/.rsi/serial.lock"}")
mkdir -p -- "$(dirname -- "$device_lock")"
cd -- "$workspace"
exec 8>>"$device_lock"
exec 9>>"$state/rerun.lock"
# The shell keeps both descriptors open through the final exec.
python3 - "$workspace" <<'PY'
import fcntl
import sys

for fd, reason in [(8, 'Another run is using this experiment device'),
                   (9, f'A run is already active in {sys.argv[1]}')]:
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        sys.exit(reason)
PY
[[ ! -e $state/rerun-started ]] || die 'This workspace already started a run. Inspect its experiment before starting another.'

# Check the available knowledge coverage before making device-specific queries.
"$runtime" @python -B "$kit/cannbot-skills/infra/knowledge-query/scripts/knowledge_query.py" discover --json \
  > "$state/cannbot-query.json"
# Set the pinned catalog after the runtime has loaded its site environment.
run_cli=("$runtime" @python -c 'import os, sys; os.environ["RSI_CANNBOT_SKILLS_ROOT"] = sys.argv[1]; os.execvp("node", ["node", *sys.argv[2:]])' "$kit/cannbot-skills" "$cli" --plugin-dir "$kit/plugin")
"${run_cli[@]}" doctor recipe.yaml --json | tee "$state/rerun-doctor.json"
id=$(cat -- "$state/rerun-id")
printf '%s\n' "$id" > "$state/rerun-started"
exec "${run_cli[@]}" run recipe.yaml --id "$id"
