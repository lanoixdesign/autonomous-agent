#!/usr/bin/env python3
"""QLoRA fine-tuning of the local router (Ministral 3 3B Instruct 2512, Apache 2.0).

Data: rows from generate_dataset.py (system + user -> one routing JSON). They become a conversational
prompt-completion dataset, so the loss is computed on the assistant JSON only (TRL completion_only_loss).

  python train.py --data data --out out            # real run (NVIDIA GPU, ~8 GB VRAM is enough)
  python train.py --dry-run                        # checks data + config without torch/GPU

Uses the current TRL API: SFTConfig(max_length=...), completion-only loss, tokenizer.pad_token,
quantization_config/peft_config passed to SFTTrainer, bf16 when the GPU supports it, else fp16.
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from common import DATA_DIR, load_export, parse_routing, read_jsonl

BASE_MODEL = "mistralai/Ministral-3-3B-Instruct-2512-BF16"
BASE_REVISION = "ef287ce8b4b5f858eaf679e9d6402265beb8624f"
# LoRA only on the language model (the vision tower is not used by the router).
LORA_TARGETS = r".*language_model.*\.(q_proj|k_proj|v_proj|o_proj|gate_proj|up_proj|down_proj)"


def to_prompt_completion(rows: list[dict]) -> list[dict]:
    return [{"prompt": r["messages"][:2], "completion": [r["messages"][2]]} for r in rows]


def check_rows(rows: list[dict], export: dict, name: str) -> None:
    bad = 0
    for r in rows:
        roles = [m["role"] for m in r["messages"]]
        decision, _ = parse_routing(r["messages"][2]["content"], export, r["offered_tools"], r["agents"])
        if roles != ["system", "user", "assistant"] or decision is None:
            bad += 1
    if bad:
        sys.exit(f"{name}: {bad} invalid rows, regenerate with generate_dataset.py")
    print(f"{name}: {len(rows)} rows OK")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data", type=Path, default=DATA_DIR)
    ap.add_argument("--out", type=Path, default=Path(__file__).resolve().parent / "out")
    ap.add_argument("--base", default=BASE_MODEL)
    ap.add_argument("--revision", default=BASE_REVISION)
    ap.add_argument("--epochs", type=float, default=2.0)
    ap.add_argument("--lr", type=float, default=2e-4)
    ap.add_argument("--batch", type=int, default=4)
    ap.add_argument("--grad-accum", type=int, default=4)
    ap.add_argument("--max-length", type=int, default=1024)
    ap.add_argument("--lora-r", type=int, default=16)
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--dry-run", action="store_true", help="validate data and config, no torch needed")
    ap.add_argument("--skip-tokenizer", action="store_true", help="dry run without downloading the tokenizer")
    args = ap.parse_args()

    export = load_export()
    train_rows = read_jsonl(args.data / "train.jsonl")
    test_rows = read_jsonl(args.data / "test.jsonl")
    check_rows(train_rows, export, "train")
    check_rows(test_rows, export, "test")
    train_ds = to_prompt_completion(train_rows)
    eval_ds = to_prompt_completion(test_rows[:200])
    config = {
        "base": args.base, "revision": args.revision, "epochs": args.epochs, "lr": args.lr,
        "batch": args.batch, "grad_accum": args.grad_accum, "max_length": args.max_length,
        "lora_r": args.lora_r, "lora_alpha": args.lora_r * 2, "targets": LORA_TARGETS, "seed": args.seed,
    }
    print(json.dumps(config, indent=2))

    if args.dry_run:
        if args.skip_tokenizer:
            print("dry run OK (tokenizer skipped)")
            return
        try:
            from transformers import AutoTokenizer  # optional: only to measure lengths
        except ImportError:
            print("dry run OK (transformers not installed: token lengths not measured)")
            return
        tok = AutoTokenizer.from_pretrained(args.base, revision=args.revision, fix_mistral_regex=True)
        lengths = sorted(len(tok(tok.apply_chat_template(r["messages"], tokenize=False))["input_ids"]) for r in train_rows[:500])
        print(f"tokens per row (500 rows): median {lengths[len(lengths) // 2]}  max {lengths[-1]}  (max_length {args.max_length})")
        if lengths[-1] > args.max_length:
            sys.exit("some rows are longer than --max-length")
        print("dry run OK")
        return

    import torch
    from datasets import Dataset
    from peft import LoraConfig
    from transformers import AutoModelForImageTextToText, AutoTokenizer, BitsAndBytesConfig
    from trl import SFTConfig, SFTTrainer

    if not torch.cuda.is_available():
        sys.exit("No CUDA GPU found. Run this on the GPU machine (see run_on_gpu.ps1 / run_on_gpu.sh).")
    bf16 = torch.cuda.is_bf16_supported()
    dtype = torch.bfloat16 if bf16 else torch.float16
    print(f"GPU: {torch.cuda.get_device_name(0)}  precision: {'bf16' if bf16 else 'fp16'}")

    tok = AutoTokenizer.from_pretrained(args.base, revision=args.revision, fix_mistral_regex=True)
    if tok.pad_token is None:
        tok.pad_token = tok.eos_token
    model = AutoModelForImageTextToText.from_pretrained(
        args.base,
        revision=args.revision,
        dtype=dtype,
        quantization_config=BitsAndBytesConfig(
            load_in_4bit=True, bnb_4bit_quant_type="nf4", bnb_4bit_use_double_quant=True, bnb_4bit_compute_dtype=dtype
        ),
        device_map={"": 0},
    )
    peft_config = LoraConfig(
        r=args.lora_r, lora_alpha=args.lora_r * 2, lora_dropout=0.05, bias="none",
        target_modules=LORA_TARGETS, task_type="CAUSAL_LM",
    )
    sft = SFTConfig(
        output_dir=str(args.out / "checkpoints"),
        num_train_epochs=args.epochs,
        learning_rate=args.lr,
        lr_scheduler_type="cosine",
        warmup_steps=0.03,
        per_device_train_batch_size=args.batch,
        per_device_eval_batch_size=args.batch,
        gradient_accumulation_steps=args.grad_accum,
        gradient_checkpointing=True,
        max_length=args.max_length,
        completion_only_loss=True,
        packing=False,
        bf16=bf16,
        fp16=not bf16,
        logging_steps=10,
        eval_strategy="steps",
        eval_steps=100,
        save_strategy="steps",
        save_steps=100,
        save_total_limit=2,
        report_to="none",
        seed=args.seed,
    )
    trainer = SFTTrainer(
        model=model,
        args=sft,
        train_dataset=Dataset.from_list(train_ds),
        eval_dataset=Dataset.from_list(eval_ds),
        processing_class=tok,
        peft_config=peft_config,
    )
    trainer.train()
    adapter = args.out / "adapter"
    trainer.save_model(str(adapter))
    tok.save_pretrained(str(adapter))
    (adapter / "router_train_config.json").write_text(json.dumps(config, indent=2), encoding="utf-8")
    print(f"LoRA adapter saved to {adapter}. Next: python export_gguf.py --out {args.out}")


if __name__ == "__main__":
    main()
