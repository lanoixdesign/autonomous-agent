"""Shared helpers for the orchestrator training kit (Python stdlib only).

Everything here reads orchestrator/tools.json, which `bun run orchestrator:tools` generates from the
app's TypeScript sources (src/orchestrator-format.ts). The dataset, the evaluation and the app use the
same prompt, the same JSON schema and the same validation rules, so they never drift apart.
"""
from __future__ import annotations

import copy
import json
import re
from pathlib import Path

HERE = Path(__file__).resolve().parent
TOOLS_JSON = HERE / "tools.json"
DATA_DIR = HERE / "data"


def load_export(path: Path = TOOLS_JSON) -> dict:
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def norm_lang(lang: str) -> str:
    return "fr" if str(lang or "").lower().startswith("fr") else "en"


def workspace_label(workspace: str) -> str:
    parts = [p for p in re.split(r"[\\/]+", str(workspace or "")) if p]
    return re.sub(r"\s+", "_", parts[-1] if parts else "workspace")[:60]


def _first_sentence(s: str, max_len: int) -> str:
    text = re.sub(r"\s+", " ", str(s or "")).strip()
    first = re.split(r"(?<=[.!?])\s", text)[0] if text else text
    return first[: max_len - 1].rstrip() + "…" if len(first) > max_len else first


def agent_line(agent: dict, routing: dict) -> str:
    role = _first_sentence(agent.get("role", ""), 120)
    return f"- {str(agent.get('name', '')).strip()}: {role or routing['agent_role_default']}"


def router_prompt(export: dict, tool_names: list[str], agents: list[dict], ctx: dict) -> str:
    """Same text as routerSystemPrompt() in src/orchestrator-format.ts."""
    r = export["routing"]
    by_name = {t["name"]: t for t in export["tools"]}
    lang = norm_lang(ctx.get("lang", "en"))
    tools_txt = "\n".join(by_name[n]["router_line"] for n in tool_names) or r["empty_list"]
    agents_txt = "\n".join(agent_line(a, r) for a in agents) or r["empty_list"]
    return (
        r["prompt_template"]
        .replace("{tu_rule}", r["tu_rule"][lang], 1)
        .replace("{lang}", lang, 1)
        .replace("{workspace}", workspace_label(ctx.get("workspace", "")), 1)
        .replace("{sandbox}", "on" if ctx.get("sandbox") else "off", 1)
        .replace("{tools}", tools_txt, 1)
        .replace("{agents}", agents_txt, 1)
    )


def routing_schema(export: dict, tool_names: list[str], agents: list[dict]) -> dict:
    """Same JSON schema as routingJsonSchema() in TS, for llama.cpp grammar-constrained output."""
    base = export["routing"]["json_schema_router_tools"]["anyOf"]
    out = []
    names = [str(a.get("name", "")).strip() for a in agents if str(a.get("name", "")).strip()]
    by_tool = {}
    for v in base:
        route = v["properties"]["route"]["const"]
        if route == "tool":
            by_tool[v["properties"]["tool"]["const"]] = v
        elif route == "agent":
            if names:
                v = copy.deepcopy(v)
                v["properties"]["agent"]["enum"] = names
                out.append(v)
        else:
            out.append(v)
    missing = [n for n in tool_names if n not in by_tool]
    if missing:
        raise ValueError(f"not router tools: {missing}")
    out.extend(by_tool[n] for n in tool_names)
    return {"anyOf": out}


def dumps(obj) -> str:
    """Compact JSON, exactly how assistant targets are written in the dataset."""
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"))


# ---- validation (mirror of schemaErrors / parseRouting in TS) ----

def _type_ok(value, t) -> bool:
    if isinstance(t, list):
        return any(_type_ok(value, x) for x in t)
    if t == "string":
        return isinstance(value, str)
    if t == "integer":
        return isinstance(value, int) and not isinstance(value, bool)
    if t == "number":
        return isinstance(value, (int, float)) and not isinstance(value, bool)
    if t == "boolean":
        return isinstance(value, bool)
    if t == "array":
        return isinstance(value, list)
    if t == "object":
        return isinstance(value, dict)
    if t == "null":
        return value is None
    return True


def schema_errors(value, schema: dict, path: str = "$") -> list[str]:
    if not isinstance(schema, dict):
        return []
    if "type" in schema and not _type_ok(value, schema["type"]):
        return [f"{path}: expected {schema['type']}"]
    errs: list[str] = []
    if isinstance(schema.get("enum"), list) and value not in schema["enum"]:
        errs.append(f"{path}: not one of {schema['enum']}")
    if isinstance(value, dict):
        props = schema.get("properties") or {}
        for r in schema.get("required") or []:
            if r not in value:
                errs.append(f"{path}: missing {r}")
        for k, v in value.items():
            if "properties" in schema and k not in props:
                errs.append(f"{path}: unknown {k}")
            elif k in props:
                errs.extend(schema_errors(v, props[k], f"{path}.{k}"))
    if isinstance(value, list) and isinstance(schema.get("items"), dict):
        for i, v in enumerate(value):
            errs.extend(schema_errors(v, schema["items"], f"{path}[{i}]"))
    return errs


def _extract_json(text: str):
    s = re.sub(r"^```(?:json)?\s*", "", str(text or "").strip(), flags=re.I)
    s = re.sub(r"```\s*$", "", s).strip()
    try:
        return json.loads(s)
    except json.JSONDecodeError:
        a, b = s.find("{"), s.rfind("}")
        if a >= 0 and b > a:
            return json.loads(s[a : b + 1])
        raise


def parse_routing(text: str, export: dict, tool_names: list[str], agents: list[dict]) -> tuple[dict | None, str]:
    """Returns (decision, "") or (None, error). Same rules as parseRouting() in TS."""
    r = export["routing"]
    try:
        obj = _extract_json(text)
    except (json.JSONDecodeError, ValueError):
        return None, "not_json"
    if not isinstance(obj, dict):
        return None, "not_object"
    keys = ",".join(sorted(obj))
    route = obj.get("route")
    if route == "answer":
        ans = obj.get("answer").strip() if isinstance(obj.get("answer"), str) else ""
        if keys != "answer,route" or not ans:
            return None, "bad_answer"
        if len(ans) > r["max_answer_chars"]:
            return None, "answer_too_long"
        return {"route": "answer", "answer": ans}, ""
    if route == "escalate":
        if keys != "reason,route" or obj.get("reason") not in r["escalate_reasons"]:
            return None, "bad_escalate"
        return {"route": "escalate", "reason": obj["reason"]}, ""
    if route == "agent":
        task = obj.get("task").strip() if isinstance(obj.get("task"), str) else ""
        if keys != "agent,route,task" or not task or len(task) > r["max_task_chars"]:
            return None, "bad_agent"
        name = str(obj.get("agent", "")).strip().lower()
        hit = next((a for a in agents if str(a.get("name", "")).strip().lower() == name), None)
        if not hit:
            return None, "unknown_agent"
        return {"route": "agent", "agent": str(hit["name"]).strip(), "task": task}, ""
    if route == "tool":
        if keys != "arguments,route,tool":
            return None, "bad_tool"
        if obj.get("tool") not in tool_names:
            return None, "unknown_tool"
        args = obj.get("arguments")
        if not isinstance(args, dict):
            return None, "bad_arguments"
        tool = next(t for t in export["tools"] if t["name"] == obj["tool"])
        errs = schema_errors(args, tool["parameters"])
        if errs:
            return None, "invalid_arguments: " + "; ".join(errs[:3])
        return {"route": "tool", "tool": obj["tool"], "arguments": args}, ""
    return None, "unknown_route"


def read_jsonl(path: Path) -> list[dict]:
    with open(path, encoding="utf-8") as f:
        return [json.loads(line) for line in f if line.strip()]


def write_jsonl(path: Path, rows: list[dict]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        for row in rows:
            f.write(json.dumps(row, ensure_ascii=False) + "\n")


def selftest() -> None:
    """Parity with the TypeScript side (uses the example rendered by TS into tools.json)."""
    export = load_export()
    ex = export["routing"]["example"]
    got = router_prompt(export, ex["tools"], ex["agents"], ex["context"])
    assert got == ex["prompt"], "router prompt differs from the TypeScript rendering"
    schema = routing_schema(export, ["web_search"], ex["agents"])
    assert len(schema["anyOf"]) == 4
    ok, _ = parse_routing('{"route":"tool","tool":"web_search","arguments":{"query":"x"}}', export, ["web_search"], [])
    assert ok and ok["tool"] == "web_search"
    bad, err = parse_routing('{"route":"tool","tool":"web_search","arguments":{}}', export, ["web_search"], [])
    assert bad is None and err.startswith("invalid_arguments")


if __name__ == "__main__":
    selftest()
    print("common.py selftest passed")
