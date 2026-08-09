# SWE-bench Verified Code Repair

id: swebench_verified_code_repair
name: SWE-bench Verified Code Repair
tags: swebench, code-repair, verifier
skill_type: user_task
recommended_for_user_tasks: true
activation_condition: Use when a future task requires generating a minimal patch for a SWE-bench Verified issue.

## Purpose

- Generate minimal production-code patches for real GitHub issues and use official SWE-bench verifier feedback to repair them.

## When To Use

- Use for patch-based software repair tasks with an issue statement, repository metadata, and verifier tests.
- Do not use for non-code tasks or tasks without a patch verifier.

## Pre-Checks

- Return a valid unified diff only.
- Prefer production-code changes over test-only changes.
- Keep the patch minimal and scoped to the issue.

## Steps

- Identify the expected behavior from the issue.
- Locate the likely implementation hook or dispatch table.
- Produce a minimal unified diff.
- After verifier failure, use failing FAIL_TO_PASS tests to repair the next patch.

## Execution Rules

- Before returning a patch, ensure it is a clean unified diff with valid file headers and internally consistent hunk line counts.
- If PASS_TO_PASS regressions appear, reduce the patch scope and preserve existing behavior outside the failing target.
- Do not include markdown fences around the patch.
- Do not modify tests in the model prediction.
- Preserve PASS_TO_PASS behavior.
- Keep the Skill compact: merge overlapping rules, remove redundant or obsolete reminders, and prefer a single conditional rule over repeated failure notes.
