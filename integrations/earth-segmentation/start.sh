#!/bin/bash
set -euo pipefail
export PYTHONPATH=/runtime
if [ ! -f /runtime/.ready ]; then
  tar -xzf /service/sam2.tar.gz -C /runtime
  python3 -m pip install --no-index --no-deps --no-build-isolation --target /runtime /service/wheels/hydra*.whl /service/wheels/omegaconf*.whl /service/wheels/portalocker*.whl /service/wheels/antlr*.tar.gz /service/wheels/iopath*.tar.gz
  SAM2_BUILD_CUDA=0 python3 -m pip install --no-index --no-deps --no-build-isolation --target /runtime /runtime/sam2-2b90b9f5ceec907a1c18123530e92e794ad901a4
  touch /runtime/.ready
fi
exec python3 -m uvicorn server:app --app-dir /service --host 0.0.0.0 --port 8080 --workers 1 --limit-concurrency 8
