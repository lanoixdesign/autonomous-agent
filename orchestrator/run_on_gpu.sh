#!/usr/bin/env bash
# Train the local router on a Linux machine with an NVIDIA GPU, in one command:
#   bash orchestrator/run_on_gpu.sh            (QUICK=1 for a tiny test run, EVAL_ROWS=200, CUDA=cu132|cu126)
# Result: orchestrator/out/router-q4_k_m.gguf -> in the app: Settings > Local mini-AI > Choose the model > My own GGUF file.
set -euo pipefail
LLAMA_TAG=b13072
EVAL_ROWS=${EVAL_ROWS:-200}
QUICK=${QUICK:-0}
cd "$(dirname "$0")"
HERE=$(pwd)

step() { printf '\n==> %s\n' "$*"; }

step "Checking the GPU"
command -v nvidia-smi >/dev/null || { echo "nvidia-smi not found: an NVIDIA GPU + driver is needed" >&2; exit 1; }
CUDA_VER=$(nvidia-smi | sed -n 's/.*CUDA Version: *\([0-9]*\.[0-9]*\).*/\1/p' | head -1)
echo "Driver CUDA version: ${CUDA_VER:-unknown}"
if [ -z "${CUDA:-}" ]; then
  if awk "BEGIN{exit !(${CUDA_VER:-0} >= 13.2)}"; then CUDA=cu132; elif awk "BEGIN{exit !(${CUDA_VER:-0} >= 12.6)}"; then CUDA=cu126; else echo "GPU driver too old" >&2; exit 1; fi
fi
TORCH_SPEC=$([ "$CUDA" = cu132 ] && echo torch==2.15.0 || echo torch==2.14.1)

step "Python virtual environment (.venv)"
[ -x .venv/bin/python ] || python3 -m venv .venv
PY="$HERE/.venv/bin/python"
"$PY" -m pip install --upgrade pip

step "PyTorch $TORCH_SPEC ($CUDA) + training libraries"
"$PY" -m pip install "$TORCH_SPEC" --index-url "https://download.pytorch.org/whl/$CUDA"
"$PY" -m pip install -r requirements.txt
"$PY" -c "import torch; assert torch.cuda.is_available(), 'CUDA not available'; print(torch.cuda.get_device_name(0))"

step "llama.cpp $LLAMA_TAG (converter + quantizer + server for the eval)"
mkdir -p tools
LLAMA="$HERE/tools/llama.cpp-$LLAMA_TAG"
if [ ! -f "$LLAMA/convert_hf_to_gguf.py" ]; then
  curl -fsSL "https://github.com/ggml-org/llama.cpp/archive/refs/tags/$LLAMA_TAG.tar.gz" | tar -xz -C tools
fi
BIN="$HERE/tools/llama-$LLAMA_TAG"
if [ ! -x "$BIN/llama-quantize" ]; then
  curl -fsSL "https://github.com/ggml-org/llama.cpp/releases/download/$LLAMA_TAG/llama-$LLAMA_TAG-bin-ubuntu-x64.tar.gz" | tar -xz -C tools
fi

step "Dataset"
if [ "$QUICK" = 1 ]; then "$PY" generate_dataset.py --train 300 --test 60; else "$PY" generate_dataset.py; fi
"$PY" stats.py

step "QLoRA training"
if [ "$QUICK" = 1 ]; then "$PY" train.py --epochs 0.2; else "$PY" train.py; fi

step "Merge fp16 -> GGUF -> Q4_K_M"
"$PY" export_gguf.py --llama-cpp "$LLAMA" --quantize "$BIN/llama-quantize"

step "Evaluation with llama-server (same engine as the app)"
LD_LIBRARY_PATH="$BIN" "$BIN/llama-server" -m out/router-q4_k_m.gguf --host 127.0.0.1 --port 8090 -c 4096 -np 1 --jinja --no-ui >out/llama-server.log 2>&1 &
SERVER=$!
trap 'kill $SERVER 2>/dev/null || true' EXIT
for _ in $(seq 1 120); do curl -sf http://127.0.0.1:8090/health >/dev/null && break; sleep 1; done
"$PY" eval.py --endpoint http://127.0.0.1:8090/v1 --limit "$EVAL_ROWS" --out out/eval-predictions.jsonl

printf '\nDone. Your model: %s/out/router-q4_k_m.gguf\n' "$HERE"
