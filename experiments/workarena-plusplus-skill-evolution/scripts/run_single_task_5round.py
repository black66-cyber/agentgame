#!/usr/bin/env python3
"""Run one real WorkArena++ task for five feedback/evolution rounds.

The script deliberately fails closed when the real WorkArena environment is not
available. It must not generate synthetic paper data.

Required external pieces:

1. browsergym-workarena + Playwright installed;
2. gated WorkArena ServiceNow/HF credentials configured;
3. an OpenClaw <-> BrowserGym action adapter that can execute actions through
   `env.step(...)` and return trace/token/runtime metadata.
"""

from __future__ import annotations

import argparse
import datetime as dt
import importlib
import json
import math
import os
import time
from pathlib import Path
from typing import Any


ROOT = Path(__file__).resolve().parents[1]
RUNS = ROOT / "runs"


SKILL_TEMPLATE = """# WorkArena Knowledge Work Skill

id: pending_skill_id
name: WorkArena Knowledge Work Skill
tags: workarena, browsergym, knowledge-work
skill_type: user_task
recommended_for_user_tasks: true
activation_condition: Use when a future subtask needs to complete a ServiceNow knowledge-work browser task in WorkArena++.
location: cache/generated/pending_skill_id.SKILL.md

## Purpose

- Reusable task pattern distilled from a WorkArena++ trace.

## When To Use

- Use for similar WorkArena++ subtasks that require browser navigation, field updates, knowledge-base lookup, service-catalog ordering, list filtering, or dashboard reading.
- Do not use when the task lacks a BrowserGym/WorkArena environment or belongs to a non-browser domain.

## Inputs

- Required WorkArena++ task instruction.
- Required BrowserGym observation, page state, chat messages, and available actions.
- Required verifier output from `env.task.validate(...)` after each attempt.

## Pre-Checks

- Confirm the WorkArena environment is reset to the target task.
- Confirm browser actions are executed through BrowserGym `env.step(...)`.
- Confirm any required credentials or instance state are available before acting.

## Steps

- Read the user instruction and identify the target ServiceNow module or object.
- Inspect the current browser observation before choosing an action.
- Execute one browser action at a time and observe the updated state.
- Prefer direct UI navigation over unsupported shortcuts.
- Stop only after the visible state appears aligned with the task goal.

## Execution Rules

- Keep actions grounded in the current observation.
- Do not assume hidden page state without inspection.
- Preserve user-specified field values exactly.
- When validation fails, use the verifier message to localize the missing or incorrect state.

## Pitfalls

- If validation reports an incorrect field or missing object, avoid repeating the same navigation path without checking the target element.
- After a failed submission, switch to inspecting the specific page region or record named by the verifier.
- For failed traces, prioritize the user correction in the next attempt.

## Output Contract

- Return a concise summary of completed browser actions.
- Include final verifier status, Q score, runtime, and token count.
- Include any remaining failure message if Q is below 1.

## Verification

- Check the WorkArena `validate()` result before returning.
- Check that the final browser state satisfies the task instruction.
- Check that the result addresses user feedback or checkpoint criteria.

## Trace Basis

- Trace summary evidence: initial bootstrap skill before real WorkArena trace.
- Output evidence: browser actions plus verifier result.
- Feedback evidence: none yet.
- Acceptance/value evidence: accepted=false, value_gate=not recorded.
"""


def require_module(name: str) -> Any:
    try:
        return importlib.import_module(name)
    except Exception as exc:  # noqa: BLE001
        raise RuntimeError(f"Missing required module {name}: {type(exc).__name__}: {exc}") from exc


def require_env() -> None:
    if not (os.environ.get("HUGGING_FACE_HUB_TOKEN") or os.environ.get("HF_TOKEN")):
        raise RuntimeError("Missing HUGGING_FACE_HUB_TOKEN or HF_TOKEN for gated WorkArena instances.")


def value(q: float, runtime_seconds: float, token_count: int, base_runtime: float, base_tokens: int, alpha: float, epsilon: float) -> float:
    return alpha * q + math.log((base_runtime + epsilon) / (runtime_seconds + epsilon)) + math.log((base_tokens + epsilon) / (token_count + epsilon))


def write_jsonl(path: Path, item: dict) -> None:
    with path.open("a", encoding="utf-8") as handle:
        handle.write(json.dumps(item, ensure_ascii=False) + "\n")


def simulated_feedback(verifier_message: str, q: float, round_index: int) -> tuple[str, str]:
    if q >= 1:
        return "approving_behavior", "The result satisfies the verifier. Preserve the successful workflow and make the skill more reusable."
    if round_index % 2 == 0:
        return "selecting_alternative_strategy", (
            "The verifier still fails. Try an alternative strategy: inspect the relevant ServiceNow record/list/form state "
            f"before repeating actions. Verifier message: {verifier_message}"
        )
    return "correcting_mistake", (
        "Correct the concrete mismatch reported by the verifier and add a pre-check so the same mistake is not repeated. "
        f"Verifier message: {verifier_message}"
    )


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--level", default="l2", choices=["l2", "l3"])
    parser.add_argument("--task-index", type=int, default=0)
    parser.add_argument("--rounds", type=int, default=5)
    parser.add_argument("--alpha", type=float, default=1.0)
    parser.add_argument("--epsilon", type=float, default=1e-6)
    args = parser.parse_args()

    require_env()
    require_module("browsergym")
    workarena = require_module("browsergym.workarena")
    browsergym_core = require_module("browsergym.core.env")

    get_all_tasks_agents = getattr(workarena, "get_all_tasks_agents")
    BrowserEnv = getattr(browsergym_core, "BrowserEnv")

    sampled = get_all_tasks_agents(filter=args.level)
    if not sampled:
        raise RuntimeError(f"No WorkArena++ tasks found for level={args.level}")
    task_entrypoint, seed = sampled[args.task_index % len(sampled)]

    run_id = dt.datetime.now().strftime("workarena_%Y%m%d_%H%M%S")
    run_dir = RUNS / run_id
    skills_dir = run_dir / "skills"
    skills_dir.mkdir(parents=True, exist_ok=False)

    initial_skill = skills_dir / "round_00_initial.SKILL.md"
    initial_skill.write_text(SKILL_TEMPLATE, encoding="utf-8")

    manifest = {
        "run_id": run_id,
        "task_source": "WorkArena++",
        "task_level": args.level,
        "task_index": args.task_index,
        "task_entrypoint": str(task_entrypoint),
        "seed": seed,
        "rounds": args.rounds,
        "alpha": args.alpha,
        "epsilon": args.epsilon,
        "status": "initialized",
    }
    (run_dir / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")

    env = BrowserEnv(task_entrypoint=task_entrypoint, headless=True)
    base_runtime = None
    base_tokens = None
    previous_value = None

    try:
        env.reset(seed=seed)
        current_skill_path = initial_skill
        rounds_path = run_dir / "rounds.jsonl"

        for round_index in range(1, args.rounds + 1):
            start = time.perf_counter()

            # TODO: replace this placeholder with the OpenClaw-BrowserGym adapter.
            # The adapter must consume task instruction, observation, chat messages,
            # current skill content, and previous feedback; then execute actions with
            # env.step(...) until it decides to stop.
            raise RuntimeError(
                "Missing OpenClaw-BrowserGym action adapter. Cannot produce real WorkArena++ execution or verifier Q."
            )

            # The code below documents the expected real data path once the adapter exists.
            verifier_message = ""
            q = 0.0
            token_count = 0
            runtime_seconds = time.perf_counter() - start
            if base_runtime is None:
                base_runtime = runtime_seconds
            if base_tokens is None:
                base_tokens = token_count
            v = value(q, runtime_seconds, token_count, base_runtime, base_tokens, args.alpha, args.epsilon)
            delta_v = None if previous_value is None else v - previous_value
            previous_value = v
            feedback_type, feedback_text = simulated_feedback(verifier_message, q, round_index)
            next_skill = skills_dir / f"round_{round_index:02d}_after_feedback.SKILL.md"
            next_skill.write_text(current_skill_path.read_text(encoding="utf-8"), encoding="utf-8")
            current_skill_path = next_skill
            write_jsonl(
                rounds_path,
                {
                    "round": round_index,
                    "task_source": "WorkArena++",
                    "task_level": args.level,
                    "task_entrypoint": str(task_entrypoint),
                    "q": q,
                    "runtime_seconds": runtime_seconds,
                    "token_count": token_count,
                    "value": v,
                    "delta_v": delta_v,
                    "accepted": q >= 1,
                    "verifier_message": verifier_message,
                    "simulated_feedback_type": feedback_type,
                    "simulated_feedback": feedback_text,
                    "skill_snapshot": str(next_skill.relative_to(run_dir)),
                },
            )
    finally:
        env.close()

    return 0


if __name__ == "__main__":
    raise SystemExit(main())

