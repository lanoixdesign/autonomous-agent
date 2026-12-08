#!/usr/bin/env python3
"""Dataset statistics: routes, intents, languages, tools, prompt sizes and train/test overlap.

Usage:  python stats.py [--data data]
"""
from __future__ import annotations

import argparse
import json
from collections import Counter
from pathlib import Path

from common import DATA_DIR, read_jsonl


def show(title: str, counter: Counter, total: int) -> None:
    print(f"\n{title}")
    for k, v in counter.most_common():
        print(f"  {k:<22} {v:>6}  {100 * v / max(total, 1):5.1f}%")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", type=Path, default=DATA_DIR)
    args = ap.parse_args()
    train = read_jsonl(args.data / "train.jsonl")
    test = read_jsonl(args.data / "test.jsonl")
    train_users = {r["messages"][1]["content"] for r in train}
    for name, rows in (("train", train), ("test", test)):
        n = len(rows)
        print(f"=== {name}: {n} rows")
        show("routes", Counter(r["route"] for r in rows), n)
        show("languages", Counter(r["lang"] for r in rows), n)
        show("intents", Counter(r["intent"] for r in rows), n)
        tools = Counter(json.loads(r["messages"][2]["content"]).get("tool") for r in rows if r["route"] == "tool")
        show("tools picked", tools, sum(tools.values()))
        sys_chars = sorted(len(r["messages"][0]["content"]) for r in rows)
        print(f"\nsystem prompt chars: min {sys_chars[0]}  median {sys_chars[n // 2]}  max {sys_chars[-1]}  (~{sys_chars[n // 2] // 4} tokens)")
    leaked = Counter(r["intent"] for r in test if r["messages"][1]["content"] in train_users)
    print(f"\ntest messages also present in train: {sum(leaked.values())}/{len(test)} (expected for fixed phrases such as greetings)")
    for k, v in leaked.most_common():
        print(f"  {k:<22} {v:>6}")


if __name__ == "__main__":
    main()
