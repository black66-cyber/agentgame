# WorkArena++ Skill Evolution Experiment

This directory is intentionally separate from the earlier CL-bench Life and mini-productivity experiments.

## Purpose

Run one real WorkArena++ task through five feedback/evolution interactions and preserve:

- one execution record per interaction;
- `Q`, runtime, token count, value and delta value;
- the verifier message from WorkArena `validate()`;
- one immutable Skill snapshot per round.

## Why this folder is separate

WorkArena++ is an environment benchmark, not a text-only benchmark. It requires:

1. `browsergym-workarena`;
2. Playwright browser runtime;
3. access to gated ServiceNow WorkArena instances from Hugging Face;
4. a BrowserGym action adapter so OpenClaw can operate `env.step(...)`.

The experiment output here must not be mixed with:

- `experiments/skill-evolution/benchmark/clbench-life`;
- `experiments/skill-evolution/results`;
- earlier self-built mini-productivity runs.

## Expected run output

Each real run should create:

```text
runs/<run_id>/
  manifest.json
  rounds.jsonl
  skills/
    round_00_initial.SKILL.md
    round_01_after_feedback.SKILL.md
    round_02_after_feedback.SKILL.md
    round_03_after_feedback.SKILL.md
    round_04_after_feedback.SKILL.md
    round_05_after_feedback.SKILL.md
```

`rounds.jsonl` has one JSON object per interaction:

```json
{
  "round": 1,
  "task_source": "WorkArena++",
  "task_level": "l2",
  "task_entrypoint": "...",
  "q": 0,
  "runtime_seconds": 0,
  "token_count": 0,
  "value": 0,
  "delta_v": null,
  "accepted": false,
  "verifier_message": "...",
  "simulated_feedback_type": "correcting_mistake",
  "simulated_feedback": "...",
  "skill_snapshot": "skills/round_01_after_feedback.SKILL.md"
}
```

## Status

Current local readiness check:

- `browsergym`: missing
- `browsergym.workarena`: missing
- `playwright`: missing
- `HUGGING_FACE_HUB_TOKEN` / `HF_TOKEN`: missing
- `SNOW_INSTANCE_*`: missing

Therefore, no real WorkArena++ verifier score can be produced yet. Any numeric result generated before these are available would be synthetic and must not be used as paper evidence.

