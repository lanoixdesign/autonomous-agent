#!/usr/bin/env python3
"""Evaluate a router model on the held-out test set.

Works with any OpenAI-compatible endpoint, in particular the app's embedded engine (llama.cpp
`llama-server`): the same prompt and the same JSON schema (grammar-constrained output) as the app.

Examples:
  # the GGUF you just trained, served by llama.cpp
  llama-server -m out/router-q4_k_m.gguf --port 8090 -c 4096 -np 1
  python eval.py --endpoint http://127.0.0.1:8090/v1 --data data/test.jsonl

  # an OpenAI-compatible server that needs a key: the key is read from an env var, never printed
  python eval.py --endpoint https://example.org/v1 --model my-model --api-key-env MY_KEY

Scores:
  valid     output parses and passes the app's validation (real tool schemas)
  route     same route as expected (answer / tool / agent / escalate)
  decision  same route AND same tool or agent
  args      decision ok AND required arguments match (free text such as file content only has to exist,
            a search query needs at least half of the expected words)
Stdlib only.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
import unicodedata
import urllib.error
import urllib.request
from collections import Counter, defaultdict
from pathlib import Path

from common import DATA_DIR, load_export, parse_routing, read_jsonl, routing_schema, write_jsonl

FREE_TEXT = {"content", "prompt", "text", "answer", "task", "title"}


def norm(v):
    if isinstance(v, str):
        v = unicodedata.normalize("NFKD", v).encode("ascii", "ignore").decode().lower()
        return " ".join(v.replace("\u00ab", "").replace("\u00bb", "").replace('"', "").split()).strip(" .")
    return v


def args_match(expected: dict, got: dict, export: dict, tool: str) -> bool:
    spec = next(t for t in export["tools"] if t["name"] == tool)
    for k in spec["parameters"].get("required", []) or list(expected):
        if k not in got:
            return False
        if k in FREE_TEXT or (tool == "image_generate" and k == "path"):
            if not str(got[k]).strip():
                return False
        elif k == "query":  # wording may differ: at least half of the expected words
            want, have = set(str(norm(expected.get(k))).split()), set(str(norm(got[k])).split())
            if len(want & have) * 2 < len(want):
                return False
        elif norm(expected.get(k)) != norm(got[k]):
            return False
    return True


def call(endpoint: str, model: str, key: str | None, messages: list, schema: dict | None, timeout: float) -> tuple[str, float]:
    body = {"model": model, "messages": messages, "temperature": 0, "max_tokens": 200}
    if schema is not None:
        body["response_format"] = {"type": "json_schema", "json_schema": {"name": "route", "schema": schema, "strict": True}}
    req = urllib.request.Request(endpoint.rstrip("/") + "/chat/completions", data=json.dumps(body).encode(), method="POST",
                                 headers={"content-type": "application/json", **({"authorization": f"Bearer {key}"} if key else {})})
    t0 = time.time()
    with urllib.request.urlopen(req, timeout=timeout) as r:
        data = json.loads(r.read().decode())
    return data["choices"][0]["message"].get("content") or "", time.time() - t0


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--endpoint", default="http://127.0.0.1:8090/v1")
    ap.add_argument("--model", default="router")
    ap.add_argument("--api-key-env", default="", help="name of an env var holding the API key (the key is never printed)")
    ap.add_argument("--data", type=Path, default=DATA_DIR / "test.jsonl")
    ap.add_argument("--limit", type=int, default=0, help="only the first N rows (0 = all)")
    ap.add_argument("--no-schema", action="store_true", help="do not send the JSON schema (tests the raw model)")
    ap.add_argument("--timeout", type=float, default=120)
    ap.add_argument("--out", type=Path, default=None, help="write per-row predictions (JSONL)")
    ap.add_argument("--min-decision", type=float, default=0.0, help="exit 1 when decision accuracy is below this (0-1)")
    args = ap.parse_args()

    export = load_export()
    rows = read_jsonl(args.data)
    if args.limit:
        rows = rows[: args.limit]
    key = os.environ.get(args.api_key_env) if args.api_key_env else None
    score = Counter()
    by_intent = defaultdict(Counter)
    errors = Counter()
    preds = []
    latencies = []
    for i, row in enumerate(rows, 1):
        expected = json.loads(row["messages"][2]["content"])
        offered, agents = row["offered_tools"], row["agents"]
        schema = None if args.no_schema else routing_schema(export, offered, agents)
        try:
            text, dt = call(args.endpoint, args.model, key, row["messages"][:2], schema, args.timeout)
            latencies.append(dt)
        except (urllib.error.URLError, TimeoutError, KeyError, json.JSONDecodeError) as e:
            text = ""
            errors[f"request: {type(e).__name__}"] += 1
        got, err = parse_routing(text, export, offered, agents)
        s = {"valid": got is not None}
        s["route"] = bool(got) and got["route"] == expected["route"]
        same = s["route"] and (
            (expected["route"] == "tool" and got["tool"] == expected["tool"])
            or (expected["route"] == "agent" and got["agent"] == expected["agent"])
            or (expected["route"] == "escalate" and got["reason"] == expected["reason"])
            or expected["route"] == "answer"
        )
        s["decision"] = bool(same)
        s["args"] = bool(same) and (expected["route"] != "tool" or args_match(expected["arguments"], got["arguments"], export, expected["tool"]))
        if err:
            errors[err.split(":")[0]] += 1
        for k, v in s.items():
            score[k] += int(v)
            by_intent[row["intent"]][k] += int(v)
        by_intent[row["intent"]]["n"] += 1
        preds.append({"id": row["id"], "intent": row["intent"], "expected": expected, "output": text, "error": err, **s})
        if i % 25 == 0 or i == len(rows):
            print(f"  {i}/{len(rows)}  decision {score['decision'] / i:.1%}", file=sys.stderr)

    n = max(len(rows), 1)
    print(f"\nrows {len(rows)}   valid {score['valid'] / n:.1%}   route {score['route'] / n:.1%}   decision {score['decision'] / n:.1%}   args {score['args'] / n:.1%}")
    if latencies:
        lat = sorted(latencies)
        print(f"latency: median {lat[len(lat) // 2]:.2f}s   p90 {lat[int(len(lat) * 0.9)]:.2f}s")
    print("\nper intent (decision / args):")
    for k, c in sorted(by_intent.items(), key=lambda kv: kv[1]["decision"] / kv[1]["n"]):
        print(f"  {k:<16} n={c['n']:<4} {c['decision'] / c['n']:6.1%} {c['args'] / c['n']:6.1%}")
    if errors:
        print("\nerrors:", dict(errors.most_common()))
    if args.out:
        write_jsonl(args.out, preds)
    if score["decision"] / n < args.min_decision:
        sys.exit(1)


if __name__ == "__main__":
    main()
