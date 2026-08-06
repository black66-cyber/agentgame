#!/usr/bin/env python3
import argparse
import csv
import json
import re
from collections import Counter, defaultdict
from pathlib import Path

from datasets import load_dataset

ROOT = Path("experiments/swebench-verified-skill-evolution")
DEFAULT_OUTPUT_DIR = ROOT / "analysis" / "task_taxonomy"
DEFAULT_DATASET = "SWE-bench/SWE-bench_Verified"
DEFAULT_SPLIT = "test"


def main():
    parser = argparse.ArgumentParser(description="Build a pre-experiment SWE-bench task taxonomy from original task fields and gold/test patches only.")
    parser.add_argument("--dataset", default=DEFAULT_DATASET)
    parser.add_argument("--split", default=DEFAULT_SPLIT)
    parser.add_argument("--output-dir", default=str(DEFAULT_OUTPUT_DIR))
    parser.add_argument("--manifest", help="Optional manifest whose train/test instance ids restrict the taxonomy input.")
    parser.add_argument("--instance-ids", help="Optional comma-separated instance ids to include.")
    parser.add_argument("--repo", action="append", default=[], help="Repo filter. Can be repeated or comma-separated.")
    parser.add_argument("--difficulty", action="append", default=[], help="Difficulty filter. Can be repeated or comma-separated, e.g. '<15 min fix'.")
    parser.add_argument("--min-family-size", type=int, default=2)
    parser.add_argument("--max-per-family-per-split", type=int, default=3, help="Cap selected train/test items from any one task family in the proposal.")
    parser.add_argument("--proposal-name", default="swebench_skill_transfer_content_matched_20x20.proposal.json")
    parser.add_argument("--target-train-count", type=int, default=20)
    parser.add_argument("--target-test-count", type=int, default=20)
    args = parser.parse_args()

    filters = collect_filters(args)
    output_dir = Path(args.output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)

    dataset = load_dataset(args.dataset, split=args.split)
    rows = []
    for ex in dataset:
        if filters["ids"] and ex["instance_id"] not in filters["ids"]:
            continue
        if filters["repos"] and ex["repo"] not in filters["repos"]:
            continue
        if filters["difficulties"] and ex.get("difficulty") not in filters["difficulties"]:
            continue
        rows.append(profile_instance(ex))

    rows.sort(key=lambda item: (item["repo"], item["task_family_label"], item["instance_id"]))
    families = summarize_families(rows)
    proposal = build_split_proposal(rows, families, args)

    write_json(output_dir / "candidate_task_taxonomy.json", {
        "schema_version": "swebench_task_taxonomy_v1",
        "dataset": args.dataset,
        "split": args.split,
        "input_policy": {
            "uses_only_original_swebench_fields": True,
            "used_fields": ["repo", "instance_id", "problem_statement", "patch", "test_patch", "FAIL_TO_PASS", "PASS_TO_PASS", "difficulty"],
            "excluded_from_clustering": ["base_result", "skill_result", "tokens", "agent_seconds", "verifier_outcome"],
            "filters": printable_filters(filters),
        },
        "task_count": len(rows),
        "difficulty_counts": dict(Counter(item.get("difficulty") or "unknown" for item in rows)),
        "repo_counts": dict(Counter(item["repo"] for item in rows)),
        "family_count": len(families),
        "families": families,
        "tasks": rows,
    })
    write_json(output_dir / args.proposal_name, proposal)
    write_csv(output_dir / "candidate_task_taxonomy.csv", rows)
    write_json(output_dir / "posthoc_run_overlay.placeholder.json", {
        "schema_version": "swebench_task_taxonomy_posthoc_overlay_v1",
        "purpose": "Populate this later from run summaries for diagnosis only. Do not use it for taxonomy or split selection.",
        "participates_in_clustering": False,
        "records": [],
    })

    print(json.dumps({
        "task_count": len(rows),
        "family_count": len(families),
        "output_dir": str(output_dir),
        "taxonomy": str(output_dir / "candidate_task_taxonomy.json"),
        "proposal": str(output_dir / args.proposal_name),
        "csv": str(output_dir / "candidate_task_taxonomy.csv"),
        "difficulty_counts": dict(Counter(item.get("difficulty") or "unknown" for item in rows)),
    }, ensure_ascii=False, indent=2))


def collect_filters(args):
    ids = set()
    if args.manifest:
        manifest = json.loads(Path(args.manifest).read_text(encoding="utf-8"))
        ids.update(manifest.get("train_instances") or [])
        ids.update(manifest.get("test_instances") or [])
    ids.update(split_csv(args.instance_ids))
    return {
        "ids": ids,
        "repos": set(flatten_csv(args.repo)),
        "difficulties": set(flatten_csv(args.difficulty)),
    }


def printable_filters(filters):
    return {key: sorted(value) for key, value in filters.items()}


def flatten_csv(items):
    out = []
    for item in items or []:
        out.extend(split_csv(item))
    return out


def split_csv(text):
    if not text:
        return []
    return [item.strip() for item in str(text).split(",") if item.strip()]


def profile_instance(ex):
    patch = ex.get("patch") or ""
    test_patch = ex.get("test_patch") or ""
    patch_stats = parse_patch(patch)
    test_stats = parse_patch(test_patch)
    file_areas = sorted({file_area(path, ex["repo"]) for path in patch_stats["files"] if path})
    test_targets = sorted({file_area(path, ex["repo"]) for path in test_stats["files"] if path})
    operation = infer_operation(ex.get("problem_statement") or "", patch, test_patch, patch_stats["files"])
    subsystem = primary_subsystem(ex["repo"], file_areas)
    family = family_label(ex["repo"], subsystem, operation, test_targets)
    return {
        "instance_id": ex["instance_id"],
        "repo": ex["repo"],
        "difficulty": ex.get("difficulty"),
        "problem_summary": summarize_problem(ex.get("problem_statement") or ""),
        "gold_patch_files": patch_stats["files"],
        "gold_patch_file_areas": file_areas,
        "gold_patch_size": {
            "files": len(patch_stats["files"]),
            "hunks": patch_stats["hunks"],
            "added_lines": patch_stats["added"],
            "removed_lines": patch_stats["removed"],
        },
        "gold_patch_operation": operation,
        "test_patch_targets": test_targets,
        "FAIL_TO_PASS_count": len(parse_test_list(ex.get("FAIL_TO_PASS"))),
        "PASS_TO_PASS_count": len(parse_test_list(ex.get("PASS_TO_PASS"))),
        "task_family_label": family,
        "taxonomy_basis": "repo + gold_patch_file_areas + gold_patch_operation + test_patch_targets + problem_statement sanity summary",
    }


def parse_patch(text):
    files = []
    hunks = 0
    added = 0
    removed = 0
    for line in text.splitlines():
        if line.startswith("diff --git "):
            match = re.match(r"diff --git a/(.*?) b/(.*)$", line)
            if match:
                files.append(match.group(2))
        elif line.startswith("@@"):
            hunks += 1
        elif line.startswith("+") and not line.startswith("+++"):
            added += 1
        elif line.startswith("-") and not line.startswith("---"):
            removed += 1
    return {"files": sorted(dict.fromkeys(files)), "hunks": hunks, "added": added, "removed": removed}


def file_area(file_path, repo):
    parts = Path(file_path).parts
    if repo == "django/django":
        if len(parts) >= 2 and parts[0] == "django":
            return "/".join(parts[:2]) + "/"
        return parts[0] + "/" if parts else "root/"
    if repo == "sympy/sympy":
        if len(parts) >= 2 and parts[0] == "sympy":
            return "/".join(parts[:2]) + "/"
        return parts[0] + "/" if parts else "root/"
    if repo == "sphinx-doc/sphinx":
        if len(parts) >= 2 and parts[0] == "sphinx":
            return "/".join(parts[:2]) + "/"
        return parts[0] + "/" if parts else "root/"
    if repo == "pytest-dev/pytest":
        if len(parts) >= 2 and parts[0] in {"src", "testing"}:
            return "/".join(parts[:2]) + "/"
        return parts[0] + "/" if parts else "root/"
    return "/".join(parts[:2]) + "/" if len(parts) >= 2 else ((parts[0] + "/") if parts else "root/")


def primary_subsystem(repo, file_areas):
    non_tests = [area for area in file_areas if not area.startswith(("tests/", "testing/", "test/"))]
    source = non_tests or file_areas or ["unknown/"]
    return source[0].rstrip("/")


def infer_operation(problem, patch, test_patch, files):
    text = "\n".join([problem, patch, test_patch]).lower()
    joined_files = " ".join(files).lower()
    if re.search(r"isinstance\(|issubclass\(|type\(|attributeerror|typeerror|valueerror|none\b|null\b", text):
        return "type guard / invalid input handling"
    if re.search(r"format|pretty|printer|repr|display|render|string|escape|quote|unicode|padding|zero-pad|trailing|punctuation|lexer|headline|message", text):
        return "string / formatting output behavior"
    if re.search(r"parse|parser|token|symbol|duration|regex|regular expression", text):
        return "parser / tokenizer edge case"
    if re.search(r"argument|argv|option|flag|command|cli|quickstart|dbshell", text) or "management/commands" in joined_files:
        return "CLI / command argument behavior"
    if re.search(r"decorator|wrapper|metadata|wraps|assignment|__name__|__doc__|signature", text):
        return "wrapper metadata preservation"
    if re.search(r"collect|collection|symlink|directory|path|filesystem|file system", text):
        return "collection / filesystem traversal behavior"
    if re.search(r"api|return|iterable|constructor|default|enum|field|widget|admin|template|autodoc|linkcheck|viewcode", text):
        return "localized API behavior change"
    if re.search(r"if |elif |else|condition|edge case|empty|zero|negative|one-element|single", text):
        return "edge-case conditional behavior"
    if len(patch.splitlines()) <= 20:
        return "small localized code change"
    return "localized behavior change"


def family_label(repo, subsystem, operation, test_targets):
    test_hint = ""
    if test_targets:
        source_targets = [target for target in test_targets if not target.startswith(("tests/", "testing/", "test/"))]
        test_hint = source_targets[0] if source_targets else test_targets[0]
    pieces = [repo, subsystem, operation]
    if test_hint and test_hint.rstrip("/") != subsystem:
        pieces.append("tests:" + test_hint.rstrip("/"))
    return " | ".join(pieces)


def summarize_problem(text):
    clean = re.sub(r"\s+", " ", text).strip()
    if not clean:
        return ""
    parts = re.split(r"(?<=[.!?])\s+", clean)
    summary = " ".join(parts[:2]).strip()
    return summary[:500]


def parse_test_list(value):
    if value is None:
        return []
    if isinstance(value, list):
        return value
    if isinstance(value, str):
        try:
            parsed = json.loads(value)
            return parsed if isinstance(parsed, list) else []
        except Exception:
            return [value] if value.strip() else []
    return []


def summarize_families(rows):
    grouped = defaultdict(list)
    for row in rows:
        grouped[row["task_family_label"]].append(row)
    families = []
    for label, items in grouped.items():
        families.append({
            "task_family_label": label,
            "count": len(items),
            "repos": dict(Counter(item["repo"] for item in items)),
            "difficulties": dict(Counter(item.get("difficulty") or "unknown" for item in items)),
            "gold_patch_operations": dict(Counter(item["gold_patch_operation"] for item in items)),
            "file_areas": dict(Counter(area for item in items for area in item["gold_patch_file_areas"])),
            "instances": [item["instance_id"] for item in items],
        })
    return sorted(families, key=lambda item: (-item["count"], item["task_family_label"]))


def build_split_proposal(rows, families, args):
    eligible_labels = [family["task_family_label"] for family in families if family["count"] >= args.min_family_size]
    grouped = defaultdict(list)
    for row in rows:
        if row["task_family_label"] in set(eligible_labels):
            grouped[row["task_family_label"]].append(row)

    ordered_groups = []
    for label in eligible_labels:
        items = sorted(grouped[label], key=lambda item: (
            item["gold_patch_size"]["files"],
            item["gold_patch_size"]["hunks"],
            item["gold_patch_size"]["added_lines"] + item["gold_patch_size"]["removed_lines"],
            item["instance_id"],
        ))
        local_train = []
        local_test = []
        for index, item in enumerate(items):
            target = local_train if index % 2 == 0 else local_test
            target.append(item["instance_id"])
        if local_train and local_test:
            ordered_groups.append({
                "task_family_label": label,
                "family_size": len(items),
                "proposed_train_instances": local_train,
                "proposed_test_instances": local_test,
            })

    train = []
    test = []
    included_groups = []
    for group in ordered_groups:
        add_train = group["proposed_train_instances"][:args.max_per_family_per_split]
        add_test = group["proposed_test_instances"][:args.max_per_family_per_split]
        picked_train = []
        picked_test = []
        for item_id in add_train:
            if len(train) < args.target_train_count:
                train.append(item_id)
                picked_train.append(item_id)
        for item_id in add_test:
            if len(test) < args.target_test_count:
                test.append(item_id)
                picked_test.append(item_id)
        if picked_train or picked_test:
            included_groups.append({
                **group,
                "selected_train_instances": picked_train,
                "selected_test_instances": picked_test,
            })
        if len(train) >= args.target_train_count and len(test) >= args.target_test_count:
            break

    return {
        "schema_version": "swebench_content_matched_split_proposal_v1",
        "selection_policy": {
            "uses_only_original_swebench_fields": True,
            "excluded_from_split_selection": ["base_result", "skill_result", "tokens", "agent_seconds", "verifier_outcome"],
            "min_family_size": args.min_family_size,
            "max_per_family_per_split": args.max_per_family_per_split,
            "target_train_count": args.target_train_count,
            "target_test_count": args.target_test_count,
            "note": "Review before running. This is a deterministic taxonomy-balanced draft, not an executed experiment manifest.",
        },
        "train_instances": train[:args.target_train_count],
        "test_instances": test[:args.target_test_count],
        "pair_groups": included_groups,
        "counts": {
            "train": len(train[:args.target_train_count]),
            "test": len(test[:args.target_test_count]),
            "train_repos": dict(Counter(instance_repo(item, rows) for item in train[:args.target_train_count])),
            "test_repos": dict(Counter(instance_repo(item, rows) for item in test[:args.target_test_count])),
        },
    }

def instance_repo(instance_id, rows):
    for row in rows:
        if row["instance_id"] == instance_id:
            return row["repo"]
    return "unknown"


def write_json(path, data):
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def write_csv(path, rows):
    fields = ["instance_id", "repo", "difficulty", "task_family_label", "problem_summary", "gold_patch_files", "gold_patch_file_areas", "gold_patch_operation", "test_patch_targets", "FAIL_TO_PASS_count", "PASS_TO_PASS_count"]
    with path.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=fields)
        writer.writeheader()
        for row in rows:
            writer.writerow({key: json.dumps(row[key], ensure_ascii=False) if isinstance(row.get(key), (list, dict)) else row.get(key) for key in fields})


if __name__ == "__main__":
    main()

