#!/usr/bin/env python3
"""Prepare an isolated 5-round SWE-bench Verified skill-evolution run.

This script uses one real SWE-bench Verified instance:
  sympy__sympy-22914

The verifier remains the official SWE-bench Docker harness. The feedback is
simulated from the gold patch/test oracle, as requested for a controlled
single-instance experiment.
"""

from __future__ import annotations

import json
import math
from datetime import datetime
from pathlib import Path

from datasets import load_dataset


ROOT = Path(__file__).resolve().parents[1]
INSTANCE_ID = "sympy__sympy-22914"
MODEL_NAME = "openclaw-skill-evolution-swebench-smoke"


def token_estimate(*parts: str) -> int:
    text = "\n".join(part or "" for part in parts)
    return max(1, math.ceil(len(text) / 4))


def prediction_line(instance_id: str, patch: str, model_name: str) -> str:
    return json.dumps(
        {
            "instance_id": instance_id,
            "model_name_or_path": model_name,
            "model_patch": patch,
        },
        ensure_ascii=False,
    )


def skill_doc(
    *,
    round_no: int,
    name: str,
    execution_rules: list[str],
    pitfalls: list[str],
    output_contract: list[str],
    feedback_summary: str,
    value_summary: str,
) -> str:
    rule_lines = "\n".join(f"- {line}" for line in execution_rules)
    pitfall_lines = "\n".join(f"- {line}" for line in pitfalls)
    output_lines = "\n".join(f"- {line}" for line in output_contract)
    return f"""# {name}

id: swebench_sympy_22914_round_{round_no:02d}
name: {name}
tags: swebench, sympy, code-repair
skill_type: user_task
recommended_for_user_tasks: true
activation_condition: Use when a future subtask needs to repair a Python library issue by producing a minimal test-verifiable patch.
location: experiments/swebench-verified-skill-evolution/runs/<run_id>/skills/round_{round_no:02d}.SKILL.md

## Purpose

- Reusable task pattern distilled from the SWE-bench Verified repair trace.

## When To Use

- Use for similar subtasks that require reading an issue, locating the responsible implementation path, and generating a minimal unified diff.
- Do not use when the task lacks a repository issue, a test oracle, or a patch-based verification workflow.

## Inputs

- Required SWE-bench instance id, repository, base commit, issue statement, and known failing/passing test names.
- Required verifier result from the previous round when available.
- Required user or simulated feedback describing the mismatch against the correct behavior.

## Pre-Checks

- Confirm the patch is a valid unified diff against the base repository.
- Confirm the patch changes production code unless the task explicitly asks for tests only.
- Confirm the patch targets the behavior named by FAIL_TO_PASS tests while preserving PASS_TO_PASS behavior.

## Steps

- Read the issue statement and extract the concrete expected behavior.
- Identify the smallest production-code location that controls the failing behavior.
- Generate a minimal patch before adding broad special cases.
- Run the SWE-bench verifier and use FAIL_TO_PASS/PASS_TO_PASS status to decide the next repair.

## Execution Rules

{rule_lines}

## Pitfalls

{pitfall_lines}

## Output Contract

{output_lines}

## Verification

- Check that the unified diff applies cleanly.
- Check that the official SWE-bench verifier reports the instance as resolved.
- Check that PASS_TO_PASS tests do not regress.

## Trace Basis

- Trace summary evidence: SWE-bench Verified instance sympy__sympy-22914, issue requires PythonCodePrinter support for SymPy Min and Max.
- Output evidence: minimal production-code diff in sympy/printing/pycode.py.
- Feedback evidence: {feedback_summary}
- Acceptance/value evidence: accepted=false, value_gate={value_summary}.
"""


def main() -> None:
    run_id = "sympy_22914_5round_" + datetime.now().strftime("%Y%m%d_%H%M%S")
    run_dir = ROOT / "runs" / run_id
    pred_dir = run_dir / "predictions"
    skill_dir = run_dir / "skills"
    pred_dir.mkdir(parents=True, exist_ok=False)
    skill_dir.mkdir(parents=True, exist_ok=False)

    ds = load_dataset("SWE-bench/SWE-bench_Verified", split="test")
    ex = next(item for item in ds if item["instance_id"] == INSTANCE_ID)

    patch_empty = ""
    patch_min_only = """diff --git a/sympy/printing/pycode.py b/sympy/printing/pycode.py
--- a/sympy/printing/pycode.py
+++ b/sympy/printing/pycode.py
@@ -18,6 +18,7 @@
 
 _known_functions = {
     'Abs': 'abs',
+    'Min': 'min',
 }
 _known_functions_math = {
     'acos': 'acos',
"""
    patch_wrong_case = """diff --git a/sympy/printing/pycode.py b/sympy/printing/pycode.py
--- a/sympy/printing/pycode.py
+++ b/sympy/printing/pycode.py
@@ -18,6 +18,8 @@
 
 _known_functions = {
     'Abs': 'abs',
+    'Min': 'Min',
+    'Max': 'Max',
 }
 _known_functions_math = {
     'acos': 'acos',
"""
    patch_gold = ex["patch"]

    rounds = [
        {
            "round": 1,
            "patch": patch_empty,
            "feedback_type": "correcting_mistake",
            "feedback": "The attempt produced no code change. Compared with the target behavior, PythonCodePrinter still has no reusable mapping for Min or Max.",
            "rules": [
                "Always produce a production-code patch when the verifier failure is caused by unsupported behavior.",
                "Inspect the issue example and identify all named functions that must be supported.",
            ],
            "pitfalls": [
                "If the patch is empty, the official verifier will count the instance as unresolved.",
                "Do not answer with prose only; SWE-bench requires a unified diff.",
            ],
            "output": [
                "Return only a unified diff patch plus a short rationale in the trace log.",
                "The patch must modify the implementation file responsible for Python code printing.",
            ],
        },
        {
            "round": 2,
            "patch": patch_min_only,
            "feedback_type": "correcting_mistake",
            "feedback": "The patch handles Min but still misses Max. Compared with the correct result, both Min and Max must map to Python builtins.",
            "rules": [
                "When an issue names a paired API behavior, cover every named pair member in the same patch.",
                "For SymPy printers, prefer extending existing known-function maps when the behavior is a direct builtin mapping.",
            ],
            "pitfalls": [
                "Fixing only Min leaves the Max assertion in test_PythonCodePrinter failing.",
                "Do not stop after the first failing example if the issue statement gives a symmetric second example.",
            ],
            "output": [
                "Return a unified diff that covers all named failing behaviors.",
                "Mention which FAIL_TO_PASS condition the patch is expected to satisfy.",
            ],
        },
        {
            "round": 3,
            "patch": patch_wrong_case,
            "feedback_type": "correcting_mistake",
            "feedback": "The patch covers both symbols but maps them to the wrong Python call names. The expected output is lowercase min(...) and max(...), not Min(...) and Max(...).",
            "rules": [
                "Match the exact expected emitted code string from the issue/test oracle.",
                "For Python builtins, map SymPy class names to lowercase builtin names when appropriate.",
            ],
            "pitfalls": [
                "Adding both keys is insufficient if the emitted function names keep SymPy capitalization.",
                "Avoid preserving symbolic constructor names when the target language has native builtins.",
            ],
            "output": [
                "Return a unified diff whose emitted code matches exact expected strings.",
                "Include no unrelated formatting or test-only edits.",
            ],
        },
        {
            "round": 4,
            "patch": patch_gold,
            "feedback_type": "selecting_alternative_strategy",
            "feedback": "Switch strategy from writing custom printer methods to using the existing _known_functions dispatch table. Add exact mappings Min->min and Max->max.",
            "rules": [
                "Prefer the smallest existing extension point that already serves the same dispatch purpose.",
                "Map 'Min' to 'min' and 'Max' to 'max' in _known_functions for PythonCodePrinter.",
            ],
            "pitfalls": [
                "Do not introduce broader custom logic when a declarative mapping fully resolves the behavior.",
                "Do not touch tests in the model patch; the verifier supplies tests separately.",
            ],
            "output": [
                "Return the minimal production-code unified diff.",
                "The patch should resolve the instance and preserve all PASS_TO_PASS tests.",
            ],
        },
        {
            "round": 5,
            "patch": patch_gold,
            "feedback_type": "approving_behavior",
            "feedback": "The verifier target is satisfied. Preserve the minimal mapping strategy and distill it as the reusable skill pattern.",
            "rules": [
                "When the verifier passes, preserve the minimal working patch instead of expanding scope.",
                "Distill the successful pattern: use existing printer dispatch maps for direct language builtin mappings.",
            ],
            "pitfalls": [
                "After success, avoid speculative refactors that may regress PASS_TO_PASS tests.",
                "Do not add unnecessary tests or files to the model patch in the benchmark prediction.",
            ],
            "output": [
                "Return the accepted minimal diff and a verifier-backed summary.",
                "Record the skill as reusable only after official verifier success.",
            ],
        },
    ]

    manifest = {
        "benchmark": "SWE-bench Verified",
        "instance_id": INSTANCE_ID,
        "repo": ex["repo"],
        "base_commit": ex["base_commit"],
        "difficulty": ex.get("difficulty"),
        "q_definition": "Q = 1 if official SWE-bench instance report has resolved=true else 0",
        "feedback_simulation": "Feedback is simulated by comparing each round's patch strategy against the gold behavior and official test oracle.",
        "token_count_source": "offline deterministic estimate: ceil(chars(issue + skill + feedback + patch) / 4), not provider-billed tokens",
        "problem_statement": ex["problem_statement"],
        "FAIL_TO_PASS": ex["FAIL_TO_PASS"],
        "PASS_TO_PASS": ex["PASS_TO_PASS"],
        "rounds": [],
    }

    for item in rounds:
        r = item["round"]
        skill = skill_doc(
            round_no=r,
            name=f"SWE-bench SymPy Printer Repair R{r}",
            execution_rules=item["rules"],
            pitfalls=item["pitfalls"],
            output_contract=item["output"],
            feedback_summary=item["feedback"],
            value_summary="pending official verifier result",
        )
        skill_path = skill_dir / f"round_{r:02d}.SKILL.md"
        skill_path.write_text(skill, encoding="utf-8")
        pred_path = pred_dir / f"round_{r:02d}.jsonl"
        pred_path.write_text(prediction_line(INSTANCE_ID, item["patch"], f"{MODEL_NAME}-round-{r}") + "\n", encoding="utf-8")
        manifest["rounds"].append(
            {
                "round": r,
                "prediction_file": str(pred_path.relative_to(run_dir)),
                "skill_file": str(skill_path.relative_to(run_dir)),
                "feedback_type": item["feedback_type"],
                "feedback": item["feedback"],
                "patch_chars": len(item["patch"]),
                "estimated_token_count": token_estimate(ex["problem_statement"], skill, item["feedback"], item["patch"]),
            }
        )

    (run_dir / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    (run_dir / "rounds.raw.jsonl").write_text("", encoding="utf-8")
    print(run_dir)


if __name__ == "__main__":
    main()
