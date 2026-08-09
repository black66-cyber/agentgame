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
- Do not include markdown fences around the patch.
- Do not modify tests in the model prediction.
- Preserve PASS_TO_PASS behavior.

## Pitfalls

- Empty patches are counted as unresolved.
- Prose-only answers are invalid.
- A patch that applies cleanly can still fail if exact output strings are wrong.

## Output Contract

- Output only a unified diff beginning with "diff --git".

## Verification
