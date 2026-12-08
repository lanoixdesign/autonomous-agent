#!/usr/bin/env python3
"""Merge the LoRA adapter in fp16, convert to GGUF with llama.cpp and quantize to Q4_K_M.

  python export_gguf.py --out out --llama-cpp ../llama.cpp
Produces out/router-q4_k_m.gguf (about 2 GB) and prints its SHA-256: that is the file you pick in the
app (Settings > Local mini-AI > Choose the model > "My own GGUF file").

--llama-cpp is a clone of https://github.com/ggml-org/llama.cpp (for convert_hf_to_gguf.py) with a
llama-quantize binary built or downloaded from its releases (--quantize to point at it).
"""
from __future__ import annotations

import argparse
import hashlib
import shutil
import subprocess
import sys
from pathlib import Path

from train import BASE_MODEL, BASE_REVISION


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", type=Path, default=Path(__file__).resolve().parent / "out")
    ap.add_argument("--base", default=BASE_MODEL)
    ap.add_argument("--revision", default=BASE_REVISION)
    ap.add_argument("--llama-cpp", type=Path, required=True, help="path to a llama.cpp clone")
    ap.add_argument("--quantize", type=Path, default=None, help="llama-quantize binary (default: search PATH and the clone)")
    ap.add_argument("--qtype", default="Q4_K_M")
    ap.add_argument("--keep-f16", action="store_true")
    args = ap.parse_args()

    adapter, merged = args.out / "adapter", args.out / "merged"
    f16 = args.out / "router-f16.gguf"
    final = args.out / f"router-{args.qtype.lower()}.gguf"
    convert = args.llama_cpp / "convert_hf_to_gguf.py"
    if not adapter.exists():
        sys.exit(f"{adapter} not found: run train.py first")
    if not convert.exists():
        sys.exit(f"{convert} not found: clone https://github.com/ggml-org/llama.cpp")
    quantize = args.quantize or shutil.which("llama-quantize")
    if not quantize:
        for cand in args.llama_cpp.glob("**/llama-quantize*"):
            if cand.is_file():
                quantize = cand
                break
    if not quantize:
        sys.exit("llama-quantize not found: download a llama.cpp release and pass --quantize")

    import torch
    from peft import PeftModel
    from transformers import AutoModelForImageTextToText, AutoTokenizer

    print("1/3 merge LoRA into the fp16 base model")
    base = AutoModelForImageTextToText.from_pretrained(args.base, revision=args.revision, dtype=torch.float16, device_map={"": "cpu"})
    model = PeftModel.from_pretrained(base, str(adapter)).merge_and_unload()
    model.save_pretrained(str(merged), safe_serialization=True)
    AutoTokenizer.from_pretrained(str(adapter), fix_mistral_regex=True).save_pretrained(str(merged))
    del model, base

    print("2/3 convert to GGUF (f16)")
    subprocess.run([sys.executable, str(convert), str(merged), "--outtype", "f16", "--outfile", str(f16)], check=True)
    print(f"3/3 quantize to {args.qtype}")
    subprocess.run([str(quantize), str(f16), str(final), args.qtype], check=True)
    if not args.keep_f16:
        f16.unlink(missing_ok=True)
    print(f"\nDone: {final}  ({final.stat().st_size / 1e9:.2f} GB)\nsha256 {sha256(final)}")


if __name__ == "__main__":
    main()
