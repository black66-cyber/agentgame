#!/usr/bin/env bash
set -euo pipefail

# Prebuild Docker images for the 40 tasks in:
#   manifests/swebench_skill_transfer_embedding_content_matched_20x20.json
#
# This is a thin convenience wrapper around prebuild_swebench_eval_images.mjs.
# The underlying script sends SWE-bench a deterministic invalid patch. A final
# "patch apply failed" outcome is expected and is counted as success when there
# is no Docker/env/build infrastructure error, because the eval image has already
# been built by that point.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
EXPERIMENT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
REPO_ROOT="$(cd "${EXPERIMENT_DIR}/../.." && pwd)"

MANIFEST="${MANIFEST:-${EXPERIMENT_DIR}/manifests/swebench_skill_transfer_embedding_content_matched_20x20.json}"
RUN_ID="${RUN_ID:-prebuild_embedding_content_matched_20x20_$(date +%Y%m%d_%H%M%S)}"
SPLIT="${SPLIT:-all}"
MAX_WORKERS="${MAX_WORKERS:-1}"
TIMEOUT_SECONDS="${TIMEOUT_SECONDS:-900}"
MAX_ATTEMPTS="${MAX_ATTEMPTS:-3}"
RETRY_DELAY_SECONDS="${RETRY_DELAY_SECONDS:-30}"
CACHE_LEVEL="${CACHE_LEVEL:-instance}"
STOP_ON_FAILURE="${STOP_ON_FAILURE:-0}"

RUN_DIR="${EXPERIMENT_DIR}/runs/${RUN_ID}"
CONSOLE_LOG="${RUN_DIR}.console.log"

mkdir -p "${RUN_DIR}"

cmd=(
  node "${SCRIPT_DIR}/prebuild_swebench_eval_images.mjs"
  --manifest "${MANIFEST}"
  --split "${SPLIT}"
  --run-id "${RUN_ID}"
  --max-workers "${MAX_WORKERS}"
  --timeout "${TIMEOUT_SECONDS}"
  --max-attempts "${MAX_ATTEMPTS}"
  --retry-delay-seconds "${RETRY_DELAY_SECONDS}"
  --cache-level "${CACHE_LEVEL}"
)

if [[ "${STOP_ON_FAILURE}" == "1" || "${STOP_ON_FAILURE}" == "true" ]]; then
  cmd+=(--stop-on-failure)
fi

cmd+=("$@")

cd "${REPO_ROOT}"

echo "[prebuild-wrapper] manifest=${MANIFEST}"
echo "[prebuild-wrapper] run_id=${RUN_ID}"
echo "[prebuild-wrapper] split=${SPLIT} max_workers=${MAX_WORKERS} timeout=${TIMEOUT_SECONDS}s max_attempts=${MAX_ATTEMPTS}"
echo "[prebuild-wrapper] console_log=${CONSOLE_LOG}"

"${cmd[@]}" 2>&1 | tee "${CONSOLE_LOG}"
exit "${PIPESTATUS[0]}"

