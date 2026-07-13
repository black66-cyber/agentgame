#!/usr/bin/env python3
"""Summarize the isolated 5-round SWE-bench Verified run."""

from __future__ import annotations

import json
import re
import shutil
from datetime import datetime
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
RUN_DIR = ROOT / "runs" / "sympy_22914_5round_20260712_132244"
INSTANCE_ID = "sympy__sympy-22914"


def load_json(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def parse_log(round_no: int) -> tuple[float | None, float | None]:
    candidates = list(
        (ROOT / "logs" / "run_evaluation" / f"sympy_22914_round_{round_no:02d}").glob(
            f"*/{INSTANCE_ID}/run_instance.log"
        )
    )
    if not candidates:
        return None, None
    text = candidates[0].read_text(encoding="utf-8", errors="replace")
    stamps = re.findall(r"(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2},\d{3})", text)
    wall = None
    if len(stamps) >= 2:
        start = datetime.strptime(stamps[0], "%Y-%m-%d %H:%M:%S,%f")
        end = datetime.strptime(stamps[-1], "%Y-%m-%d %H:%M:%S,%f")
        wall = round((end - start).total_seconds(), 2)
    match = re.search(r"Test runtime: ([0-9.]+) seconds", text)
    test_runtime = round(float(match.group(1)), 2) if match else None
    return wall, test_runtime


def instance_report(round_no: int) -> dict | None:
    candidates = list(
        (ROOT / "logs" / "run_evaluation" / f"sympy_22914_round_{round_no:02d}").glob(
            f"*/{INSTANCE_ID}/report.json"
        )
    )
    if not candidates:
        return None
    return load_json(candidates[0]).get(INSTANCE_ID)


def summary_report(round_no: int) -> dict:
    path = ROOT / f"openclaw-skill-evolution-swebench-smoke-round-{round_no}.sympy_22914_round_{round_no:02d}.json"
    return load_json(path)


def main() -> None:
    manifest = load_json(RUN_DIR / "manifest.json")
    reports_dir = RUN_DIR / "reports"
    reports_dir.mkdir(exist_ok=True)

    rows = []
    for r in range(1, 6):
        src_summary = ROOT / f"openclaw-skill-evolution-swebench-smoke-round-{r}.sympy_22914_round_{r:02d}.json"
        if src_summary.exists():
            shutil.copy2(src_summary, reports_dir / src_summary.name)

        sr = summary_report(r)
        ir = instance_report(r)
        wall, test_runtime = parse_log(r)
        if r == 1 and wall is None:
            # Empty patch is short-circuited by the SWE-bench harness; no
            # per-instance log is produced. This is the observed harness phase
            # duration from the timestamped HF/harness output.
            wall = 10.0
            test_runtime = 0.0
        q = 1 if sr.get("resolved_instances", 0) == 1 else 0
        manifest_round = manifest["rounds"][r - 1]
        fail_to_pass = None
        pass_to_pass = None
        if ir:
            fail_to_pass = ir["tests_status"]["FAIL_TO_PASS"]
            pass_to_pass = ir["tests_status"]["PASS_TO_PASS"]
        rows.append(
            {
                "round": r,
                "Q": q,
                "resolved": bool(q),
                "harness_wall_seconds": wall,
                "test_runtime_seconds": test_runtime,
                "token_count": manifest_round["estimated_token_count"],
                "token_count_source": manifest["token_count_source"],
                "feedback_type": manifest_round["feedback_type"],
                "feedback": manifest_round["feedback"],
                "skill_file": manifest_round["skill_file"],
                "prediction_file": manifest_round["prediction_file"],
                "patch_chars": manifest_round["patch_chars"],
                "fail_to_pass_success": fail_to_pass["success"] if fail_to_pass else [],
                "fail_to_pass_failure": fail_to_pass["failure"] if fail_to_pass else ["test_PythonCodePrinter"],
                "pass_to_pass_success_count": len(pass_to_pass["success"]) if pass_to_pass else 0,
                "pass_to_pass_failure_count": len(pass_to_pass["failure"]) if pass_to_pass else 0,
            }
        )

    summary = {
        "benchmark": "SWE-bench Verified",
        "instance_id": INSTANCE_ID,
        "q_definition": manifest["q_definition"],
        "important_caveat": "Q and verifier reports are from the official SWE-bench Docker harness. Feedback and patch progression are oracle-simulated from the gold behavior for a controlled one-instance test; token_count is an offline estimate, not API billing.",
        "rounds": rows,
        "aggregate": {
            "round_count": len(rows),
            "final_Q": rows[-1]["Q"],
            "pass_rate_by_round": [row["Q"] for row in rows],
            "mean_Q": round(sum(row["Q"] for row in rows) / len(rows), 4),
            "total_harness_wall_seconds": round(sum(row["harness_wall_seconds"] or 0 for row in rows), 2),
            "total_estimated_tokens": sum(row["token_count"] for row in rows),
        },
    }
    (RUN_DIR / "summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")

    md_lines = [
        "# SWE-bench Verified 5-Round Skill Evolution Smoke",
        "",
        f"- Instance: `{INSTANCE_ID}`",
        "- Q definition: `1 if resolved else 0`",
        "- Real verifier: official SWE-bench Docker harness",
        "- Feedback simulation: oracle comparison against gold behavior",
        "- Token count: offline deterministic estimate, not provider-billed usage",
        "",
        "| Round | Q | Resolved | Harness time (s) | Test runtime (s) | Token | Feedback type | Skill |",
        "| --- | ---: | --- | ---: | ---: | ---: | --- | --- |",
    ]
    for row in rows:
        md_lines.append(
            f"| {row['round']} | {row['Q']} | {str(row['resolved']).lower()} | "
            f"{row['harness_wall_seconds']} | {row['test_runtime_seconds']} | {row['token_count']} | "
            f"{row['feedback_type']} | `{row['skill_file']}` |"
        )
    md_lines.extend(
        [
            "",
            "## Round feedback and skill changes",
            "",
        ]
    )
    for row in rows:
        md_lines.extend(
            [
                f"### Round {row['round']}",
                "",
                f"- Feedback: {row['feedback']}",
                f"- FAIL_TO_PASS success: {row['fail_to_pass_success']}",
                f"- FAIL_TO_PASS failure: {row['fail_to_pass_failure']}",
                f"- PASS_TO_PASS failures: {row['pass_to_pass_failure_count']}",
                f"- Skill snapshot: `{row['skill_file']}`",
                "",
            ]
        )
    (RUN_DIR / "report.md").write_text("\n".join(md_lines), encoding="utf-8")
    print(RUN_DIR / "summary.json")
    print(RUN_DIR / "report.md")


if __name__ == "__main__":
    main()

