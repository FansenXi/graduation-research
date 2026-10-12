#!/usr/bin/env bash
set -euo pipefail
# Use an existing base image ID; do not snapshot another project's container.
: "${GRAD_BASE_IMAGE:?Set GRAD_BASE_IMAGE to a locally available compatible image ID}"
grad_workspace="${GRAD_WORKSPACE:-${HOME}/xfs-grad-dev}"
if docker container inspect xfs-grad-dev >/dev/null 2>&1; then
  echo 'xfs-grad-dev already exists; inspect it before changing its configuration.'
  exit 0
fi
mkdir -p "$grad_workspace"
docker run -d --name xfs-grad-dev --gpus all --shm-size=16g \
  --mount "type=bind,src=${grad_workspace},dst=/workspace" \
  --workdir /workspace --entrypoint /bin/bash \
  "$GRAD_BASE_IMAGE" -lc 'sleep infinity'
