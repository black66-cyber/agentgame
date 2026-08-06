#!/usr/bin/env python3
"""Build SWE-bench task clusters from problem statements and gold patches.

This script is intentionally pre-experiment: it uses only SWE-bench original
fields and never reads prior run outcomes, tokens, or verifier results.
"""

import argparse
import csv
import hashlib
import json
import math
import os
import re
import sys
import time
import urllib.error
import urllib.request
from collections import Counter, defaultdict, deque
from pathlib import Path

from datasets import load_dataset

ROOT = Path("experiments/swebench-verified-skill-evolution")
DEFAULT_DATASET = "SWE-bench/SWE-bench_Verified"
DEFAULT_SPLIT = "test"
DEFAULT_OUTPUT_DIR = ROOT / "analysis" / "embedding_clusters" / "verified_lt15"
DEFAULT_MANIFEST_TEMPLATE = ROOT / "manifests" / "swebench_skill_transfer_lt15_stable_20x20.json"
DEFAULT_MANIFEST_NAME = "swebench_skill_transfer_embedding_content_matched_20x20.json"


def main():
    parser = argparse.ArgumentParser(description="Cluster SWE-bench tasks using problem_statement and gold patch embeddings.")
    parser.add_argument("--dataset", default=DEFAULT_DATASET)
    parser.add_argument("--split", default=DEFAULT_SPLIT)
    parser.add_argument("--output-dir", default=str(DEFAULT_OUTPUT_DIR))
    parser.add_argument("--manifest-template", default=str(DEFAULT_MANIFEST_TEMPLATE), help="Manifest template used to copy runtime/recommended_environment/skill_budget fields into the generated experiment manifest.")
    parser.add_argument("--manifest-output", help="Path for a runner-ready swebench_skill_transfer_v1 manifest. Default: output-dir/swebench_skill_transfer_embedding_content_matched_20x20.json")
    parser.add_argument("--no-manifest-output", action="store_true", help="Do not generate the runner-ready experiment manifest.")
    parser.add_argument("--difficulty", action="append", default=["<15 min fix"], help="Difficulty filter. Repeat or comma-separate. Default: <15 min fix")
    parser.add_argument("--repo", action="append", default=[], help="Repo filter. Repeat or comma-separate.")
    parser.add_argument("--manifest", help="Optional manifest whose train/test ids restrict candidate tasks.")
    parser.add_argument("--instance-ids", help="Optional comma-separated ids to restrict candidate tasks.")
    parser.add_argument("--same-repo", action=argparse.BooleanOptionalAction, default=True)
    parser.add_argument("--same-difficulty", action=argparse.BooleanOptionalAction, default=True)
    parser.add_argument("--problem-weight", type=float, default=0.40)
    parser.add_argument("--patch-weight", type=float, default=0.45)
    parser.add_argument("--source-weight", type=float, default=0.15)
    parser.add_argument("--min-problem-sim", type=float, default=0.65)
    parser.add_argument("--min-patch-sim", type=float, default=0.70)
    parser.add_argument("--min-combined-sim", type=float, default=0.72)
    parser.add_argument("--veto-problem-sim", type=float, default=0.55)
    parser.add_argument("--veto-patch-sim", type=float, default=0.60)
    parser.add_argument("--min-cluster-size", type=int, default=4)
    parser.add_argument("--target-train-count", type=int, default=20)
    parser.add_argument("--target-test-count", type=int, default=20)
    parser.add_argument("--max-per-cluster-per-split", type=int, default=4)
    parser.add_argument("--batch-size", type=int, default=20)
    parser.add_argument("--max-problem-chars", type=int, default=6000)
    parser.add_argument("--max-patch-chars", type=int, default=8000)
    parser.add_argument("--cache-file", help="Embedding cache JSONL. Default: output-dir/embedding_cache.jsonl")
    parser.add_argument("--dry-run-no-embeddings", action="store_true", help="Load/filter tasks and write candidate JSON, but do not call embeddings.")
    args = parser.parse_args()

    validate_weights(args)
    output_dir = Path(args.output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    cache_file = Path(args.cache_file) if args.cache_file else output_dir / "embedding_cache.jsonl"

    filters = collect_filters(args)
    dataset = load_dataset(args.dataset, split=args.split)
    tasks = []
    for ex in dataset:
        if filters["ids"] and ex["instance_id"] not in filters["ids"]:
            continue
        if filters["repos"] and ex["repo"] not in filters["repos"]:
            continue
        if filters["difficulties"] and ex.get("difficulty") not in filters["difficulties"]:
            continue
        tasks.append(profile_task(ex, args))
    tasks.sort(key=lambda item: (item["repo"], item.get("difficulty") or "", item["instance_id"]))

    write_json(output_dir / "candidate_tasks.json", {
        "schema_version": "swebench_embedding_cluster_candidates_v1",
        "dataset": args.dataset,
        "split": args.split,
        "task_count": len(tasks),
        "filters": printable_filters(filters),
        "input_policy": input_policy(),
        "difficulty_counts": dict(Counter(item.get("difficulty") or "unknown" for item in tasks)),
        "repo_counts": dict(Counter(item["repo"] for item in tasks)),
        "tasks": tasks,
    })

    if args.dry_run_no_embeddings:
        print(json.dumps({"task_count": len(tasks), "candidate_tasks": str(output_dir / "candidate_tasks.json"), "dry_run_no_embeddings": True}, ensure_ascii=False, indent=2))
        return

    embedder = OpenAICompatibleEmbedder.from_env()
    cache = EmbeddingCache(cache_file)
    model = embedder.model
    problem_texts = {task["instance_id"]: task["problem_embedding_text"] for task in tasks}
    patch_texts = {task["instance_id"]: task["patch_embedding_text"] for task in tasks}
    problem_vectors = embed_text_map(problem_texts, "problem", model, embedder, cache, args.batch_size)
    patch_vectors = embed_text_map(patch_texts, "patch", model, embedder, cache, args.batch_size)
    cache.flush()

    diagnostics = compute_similarity_diagnostics(tasks, problem_vectors, patch_vectors, args)
    edges = compute_edges(tasks, problem_vectors, patch_vectors, args)
    clusters = build_clusters(tasks, edges, args.min_cluster_size)
    proposal = build_proposal(tasks, clusters, edges, args)

    write_json(output_dir / "similarity_diagnostics.json", diagnostics)
    write_json(output_dir / "similarity_edges.json", {
        "schema_version": "swebench_embedding_similarity_edges_v1",
        "model": model,
        "thresholds": thresholds(args),
        "edge_count": len(edges),
        "edges": edges,
    })
    write_csv(output_dir / "similarity_edges.csv", edges, ["left", "right", "repo", "difficulty", "problem_sim", "patch_sim", "source_area_sim", "combined_sim"])
    write_json(output_dir / "clusters.json", {
        "schema_version": "swebench_embedding_clusters_v1",
        "model": model,
        "cluster_count": len(clusters),
        "clusters": clusters,
    })
    proposal_path = output_dir / "swebench_embedding_content_matched_20x20.proposal.json"
    write_json(proposal_path, proposal)
    review_path = output_dir / "selected_20x20_embedding_review.md"
    write_review_md(review_path, tasks, proposal, edges, clusters)
    manifest_path = None
    if not args.no_manifest_output:
        manifest_path = Path(args.manifest_output) if args.manifest_output else output_dir / DEFAULT_MANIFEST_NAME
        manifest = build_experiment_manifest(tasks, proposal, args, model, proposal_path, review_path)
        write_json(manifest_path, manifest)

    print(json.dumps({
        "task_count": len(tasks),
        "edge_count": len(edges),
        "cluster_count": len(clusters),
        "proposal_train": len(proposal["train_instances"]),
        "proposal_test": len(proposal["test_instances"]),
        "output_dir": str(output_dir),
        "proposal": str(proposal_path),
        "manifest": str(manifest_path) if manifest_path else None,
        "review": str(review_path),
    }, ensure_ascii=False, indent=2))


def validate_weights(args):
    total = args.problem_weight + args.patch_weight + args.source_weight
    if total <= 0:
        raise SystemExit("Similarity weights must sum to a positive value")
    args.problem_weight /= total
    args.patch_weight /= total
    args.source_weight /= total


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


def input_policy():
    return {
        "uses_only_original_swebench_fields": True,
        "primary_clustering_fields": ["problem_statement", "patch"],
        "secondary_clustering_fields": ["repo", "difficulty", "gold_patch_source_area"],
        "not_used_for_clustering": ["base_result", "skill_result", "tokens", "agent_seconds", "verifier_outcome", "FAIL_TO_PASS_count", "PASS_TO_PASS_count", "patch_size", "test_patch_targets"],
    }


def profile_task(ex, args):
    patch = ex.get("patch") or ""
    parsed_patch = parse_patch(patch)
    source_areas = sorted({source_area(path, ex["repo"]) for path in parsed_patch["files"]})
    problem = normalize_text(ex.get("problem_statement") or "")
    patch_summary = render_patch_semantic_text(patch, parsed_patch, source_areas, args.max_patch_chars)
    return {
        "instance_id": ex["instance_id"],
        "repo": ex["repo"],
        "difficulty": ex.get("difficulty"),
        "problem_statement": problem,
        "problem_summary": first_sentences(problem, 2, 700),
        "gold_patch_files": parsed_patch["files"],
        "gold_patch_source_areas": source_areas,
        "gold_patch_hunk_headers": [h["header"] for h in parsed_patch["hunks"]],
        "gold_patch_changed_line_samples": changed_line_samples(parsed_patch, 24),
        "problem_embedding_text": truncate("Problem statement:\n" + problem, args.max_problem_chars),
        "patch_embedding_text": patch_summary,
    }


def parse_patch(text):
    files = []
    hunks = []
    current_file = None
    for line in (text or "").splitlines():
        if line.startswith("diff --git "):
            match = re.match(r"diff --git a/(.*?) b/(.*)$", line)
            current_file = match.group(2) if match else None
            if current_file:
                files.append(current_file)
        elif line.startswith("@@"):
            hunks.append({"file": current_file, "header": line, "added": [], "removed": [], "context": []})
        elif hunks and line.startswith("+") and not line.startswith("+++"):
            hunks[-1]["added"].append(line[1:])
        elif hunks and line.startswith("-") and not line.startswith("---"):
            hunks[-1]["removed"].append(line[1:])
        elif hunks and line.startswith(" "):
            stripped = line[1:].strip()
            if stripped:
                hunks[-1]["context"].append(stripped)
    return {"files": list(dict.fromkeys(files)), "hunks": hunks}


def source_area(path, repo):
    parts = Path(path).parts
    if not parts:
        return "root/"
    if repo == "django/django" and len(parts) >= 2 and parts[0] == "django":
        return "/".join(parts[:2]) + "/"
    if repo == "sympy/sympy" and len(parts) >= 2 and parts[0] == "sympy":
        return "/".join(parts[:2]) + "/"
    if repo == "sphinx-doc/sphinx" and len(parts) >= 2 and parts[0] == "sphinx":
        return "/".join(parts[:2]) + "/"
    if repo == "pytest-dev/pytest" and len(parts) >= 2 and parts[0] in {"src", "testing"}:
        return "/".join(parts[:2]) + "/"
    if len(parts) >= 2:
        return "/".join(parts[:2]) + "/"
    return parts[0] + "/"


def render_patch_semantic_text(raw_patch, parsed, source_areas, max_chars):
    lines = []
    lines.append("Gold patch semantic evidence")
    lines.append("Files changed: " + ", ".join(parsed["files"]))
    lines.append("Source areas: " + ", ".join(source_areas))
    for hunk in parsed["hunks"]:
        lines.append("")
        lines.append("File: " + str(hunk["file"]))
        lines.append("Hunk: " + hunk["header"])
        if hunk["context"]:
            lines.append("Context: " + " | ".join(hunk["context"][:8]))
        if hunk["removed"]:
            lines.append("Removed lines:")
            lines.extend("- " + line.strip() for line in hunk["removed"] if line.strip())
        if hunk["added"]:
            lines.append("Added lines:")
            lines.extend("+ " + line.strip() for line in hunk["added"] if line.strip())
    text = "\n".join(lines).strip()
    if not text:
        text = raw_patch or "empty patch"
    return truncate(text, max_chars)


def changed_line_samples(parsed, limit):
    result = []
    for hunk in parsed["hunks"]:
        for line in hunk["removed"]:
            if line.strip():
                result.append("- " + line.strip())
        for line in hunk["added"]:
            if line.strip():
                result.append("+ " + line.strip())
        if len(result) >= limit:
            break
    return result[:limit]


def normalize_text(text):
    return re.sub(r"\n{3,}", "\n\n", str(text or "").replace("\r\n", "\n").replace("\r", "\n")).strip()


def first_sentences(text, count, max_chars):
    clean = re.sub(r"\s+", " ", text).strip()
    parts = re.split(r"(?<=[.!?])\s+", clean)
    return truncate(" ".join(parts[:count]).strip(), max_chars)


def truncate(text, max_chars):
    text = str(text or "")
    if max_chars and len(text) > max_chars:
        return text[:max_chars] + "\n[TRUNCATED]"
    return text


class OpenAICompatibleEmbedder:
    def __init__(self, api_key, base_url, model, timeout=120, max_retries=5):
        self.api_key = api_key
        self.base_url = base_url.rstrip("/")
        self.model = model
        self.timeout = timeout
        self.max_retries = max_retries

    @classmethod
    def from_env(cls):
        api_key = os.environ.get("OPENAI_API_KEY")
        model = os.environ.get("OPENAI_EMBEDDING_MODEL") or os.environ.get("OPENAI_MODEL")
        base_url = os.environ.get("OPENAI_BASE_URL", "https://api.openai.com/v1")
        if not api_key:
            raise SystemExit("OPENAI_API_KEY is required")
        if not model:
            raise SystemExit("OPENAI_EMBEDDING_MODEL is required")
        return cls(api_key=api_key, base_url=base_url, model=model)

    def embeddings_url(self):
        if self.base_url.endswith("/embeddings"):
            return self.base_url
        if self.base_url.endswith("/v1"):
            return self.base_url + "/embeddings"
        return self.base_url + "/v1/embeddings"

    def embed_batch(self, texts):
        payload = json.dumps({"model": self.model, "input": texts}).encode("utf-8")
        request = urllib.request.Request(
            self.embeddings_url(),
            data=payload,
            headers={"Authorization": "Bearer " + self.api_key, "Content-Type": "application/json"},
            method="POST",
        )
        for attempt in range(1, self.max_retries + 1):
            try:
                with urllib.request.urlopen(request, timeout=self.timeout) as response:
                    data = json.loads(response.read().decode("utf-8"))
                    items = sorted(data["data"], key=lambda item: item["index"])
                    return [item["embedding"] for item in items]
            except urllib.error.HTTPError as error:
                body = error.read().decode("utf-8", errors="replace")
                if attempt >= self.max_retries or error.code not in {429, 500, 502, 503, 504}:
                    hint = ""
                    if error.code == 400 and "batch size" in body.lower():
                        hint = "\nHint: this embedding endpoint has a small max batch size. Re-run with --batch-size 20 or lower."
                    raise RuntimeError(f"Embedding HTTP {error.code}: {body[:1000]}{hint}") from error
            except Exception:
                if attempt >= self.max_retries:
                    raise
            time.sleep(min(30, 2 ** attempt))
        raise RuntimeError("Embedding request failed after retries")


class EmbeddingCache:
    def __init__(self, path):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.items = {}
        self.new_items = []
        if self.path.exists():
            for line in self.path.read_text(encoding="utf-8").splitlines():
                if line.strip():
                    row = json.loads(line)
                    self.items[row["key"]] = row["embedding"]

    def key(self, model, kind, text):
        digest = hashlib.sha256((model + "\0" + kind + "\0" + text).encode("utf-8")).hexdigest()
        return digest

    def get(self, model, kind, text):
        return self.items.get(self.key(model, kind, text))

    def put(self, model, kind, text, embedding):
        key = self.key(model, kind, text)
        self.items[key] = embedding
        self.new_items.append({"key": key, "model": model, "kind": kind, "text_sha256": hashlib.sha256(text.encode("utf-8")).hexdigest(), "embedding": embedding})

    def flush(self):
        if not self.new_items:
            return
        with self.path.open("a", encoding="utf-8") as handle:
            for item in self.new_items:
                handle.write(json.dumps(item, ensure_ascii=False) + "\n")
        self.new_items = []


def embed_text_map(text_map, kind, model, embedder, cache, batch_size):
    result = {}
    missing = []
    for instance_id, text in text_map.items():
        cached = cache.get(model, kind, text)
        if cached is None:
            missing.append((instance_id, text))
        else:
            result[instance_id] = cached
    for offset in range(0, len(missing), batch_size):
        chunk = missing[offset:offset + batch_size]
        vectors = embedder.embed_batch([text for _, text in chunk])
        for (instance_id, text), vector in zip(chunk, vectors):
            result[instance_id] = vector
            cache.put(model, kind, text, vector)
        cache.flush()
        print(f"[embed] {kind} {min(offset + batch_size, len(missing))}/{len(missing)} new embeddings", file=sys.stderr)
    return result


def compute_similarity_diagnostics(tasks, problem_vectors, patch_vectors, args):
    pairs = []
    for i, left in enumerate(tasks):
        for right in tasks[i + 1:]:
            if args.same_repo and left["repo"] != right["repo"]:
                continue
            if args.same_difficulty and left.get("difficulty") != right.get("difficulty"):
                continue
            problem_sim = cosine(problem_vectors[left["instance_id"]], problem_vectors[right["instance_id"]])
            patch_sim = cosine(patch_vectors[left["instance_id"]], patch_vectors[right["instance_id"]])
            source_sim = jaccard(set(left["gold_patch_source_areas"]), set(right["gold_patch_source_areas"]))
            combined = args.problem_weight * problem_sim + args.patch_weight * patch_sim + args.source_weight * source_sim
            pairs.append({"problem": problem_sim, "patch": patch_sim, "source": source_sim, "combined": combined})
    grids = []
    for min_problem in [0.45, 0.50, 0.55, 0.60, 0.65]:
        for min_patch in [0.50, 0.55, 0.60, 0.65, 0.70]:
            for min_combined in [0.58, 0.62, 0.66, 0.70, 0.72]:
                count = sum(1 for p in pairs if p["problem"] >= min_problem and p["patch"] >= min_patch and p["combined"] >= min_combined)
                if count:
                    grids.append({
                        "min_problem_sim": min_problem,
                        "min_patch_sim": min_patch,
                        "min_combined_sim": min_combined,
                        "edge_count": count,
                    })
    grids.sort(key=lambda item: (abs(item["edge_count"] - 120), -item["min_patch_sim"], -item["min_problem_sim"], -item["min_combined_sim"]))
    return {
        "schema_version": "swebench_embedding_similarity_diagnostics_v1",
        "hard_filters": {"same_repo": args.same_repo, "same_difficulty": args.same_difficulty},
        "pair_count_before_similarity_thresholds": len(pairs),
        "quantiles": {
            "problem_sim": quantiles([p["problem"] for p in pairs]),
            "patch_sim": quantiles([p["patch"] for p in pairs]),
            "source_area_sim": quantiles([p["source"] for p in pairs]),
            "combined_sim": quantiles([p["combined"] for p in pairs]),
        },
        "current_thresholds": thresholds(args),
        "threshold_grid_near_120_edges": grids[:30],
    }


def quantiles(values):
    if not values:
        return {}
    values = sorted(values)
    def q(frac):
        idx = min(len(values) - 1, max(0, round(frac * (len(values) - 1))))
        return round(values[idx], 6)
    return {"min": round(values[0], 6), "p25": q(0.25), "p50": q(0.50), "p75": q(0.75), "p90": q(0.90), "p95": q(0.95), "p99": q(0.99), "max": round(values[-1], 6)}

def compute_edges(tasks, problem_vectors, patch_vectors, args):
    by_id = {task["instance_id"]: task for task in tasks}
    edges = []
    for i, left in enumerate(tasks):
        for right in tasks[i + 1:]:
            if args.same_repo and left["repo"] != right["repo"]:
                continue
            if args.same_difficulty and left.get("difficulty") != right.get("difficulty"):
                continue
            problem_sim = cosine(problem_vectors[left["instance_id"]], problem_vectors[right["instance_id"]])
            patch_sim = cosine(patch_vectors[left["instance_id"]], patch_vectors[right["instance_id"]])
            source_sim = jaccard(set(left["gold_patch_source_areas"]), set(right["gold_patch_source_areas"]))
            combined = args.problem_weight * problem_sim + args.patch_weight * patch_sim + args.source_weight * source_sim
            if problem_sim < args.veto_problem_sim or patch_sim < args.veto_patch_sim:
                continue
            if problem_sim < args.min_problem_sim or patch_sim < args.min_patch_sim or combined < args.min_combined_sim:
                continue
            edges.append({
                "left": left["instance_id"],
                "right": right["instance_id"],
                "repo": left["repo"],
                "difficulty": left.get("difficulty"),
                "problem_sim": round(problem_sim, 6),
                "patch_sim": round(patch_sim, 6),
                "source_area_sim": round(source_sim, 6),
                "combined_sim": round(combined, 6),
                "left_summary": left["problem_summary"],
                "right_summary": right["problem_summary"],
                "left_patch_files": left["gold_patch_files"],
                "right_patch_files": right["gold_patch_files"],
            })
    edges.sort(key=lambda item: (-item["combined_sim"], -item["patch_sim"], -item["problem_sim"], item["left"], item["right"]))
    return edges


def cosine(a, b):
    dot = sum(x * y for x, y in zip(a, b))
    na = math.sqrt(sum(x * x for x in a))
    nb = math.sqrt(sum(y * y for y in b))
    if na == 0 or nb == 0:
        return 0.0
    return dot / (na * nb)


def jaccard(a, b):
    if not a and not b:
        return 0.0
    return len(a & b) / len(a | b)


def build_clusters(tasks, edges, min_cluster_size):
    task_by_id = {task["instance_id"]: task for task in tasks}
    graph = defaultdict(list)
    edge_by_pair = {}
    for edge in edges:
        graph[edge["left"]].append(edge["right"])
        graph[edge["right"]].append(edge["left"])
        edge_by_pair[frozenset([edge["left"], edge["right"]])] = edge
    seen = set()
    clusters = []
    for task in tasks:
        start = task["instance_id"]
        if start in seen or start not in graph:
            continue
        queue = deque([start])
        seen.add(start)
        nodes = []
        while queue:
            item = queue.popleft()
            nodes.append(item)
            for nxt in graph[item]:
                if nxt not in seen:
                    seen.add(nxt)
                    queue.append(nxt)
        if len(nodes) < min_cluster_size:
            continue
        cluster_edges = [edge_by_pair[frozenset([a, b])] for idx, a in enumerate(nodes) for b in nodes[idx + 1:] if frozenset([a, b]) in edge_by_pair]
        avg_combined = sum(edge["combined_sim"] for edge in cluster_edges) / len(cluster_edges) if cluster_edges else 0
        avg_patch = sum(edge["patch_sim"] for edge in cluster_edges) / len(cluster_edges) if cluster_edges else 0
        clusters.append({
            "cluster_id": "C" + str(len(clusters) + 1).zfill(2),
            "size": len(nodes),
            "repo_counts": dict(Counter(task_by_id[node]["repo"] for node in nodes)),
            "difficulty_counts": dict(Counter(task_by_id[node].get("difficulty") or "unknown" for node in nodes)),
            "source_areas": dict(Counter(area for node in nodes for area in task_by_id[node]["gold_patch_source_areas"])),
            "avg_combined_sim": round(avg_combined, 6),
            "avg_patch_sim": round(avg_patch, 6),
            "edge_count": len(cluster_edges),
            "instances": sorted(nodes),
            "top_edges": sorted(cluster_edges, key=lambda item: -item["combined_sim"])[:10],
        })
    clusters.sort(key=lambda item: (-item["avg_combined_sim"], -item["avg_patch_sim"], -item["size"], item["cluster_id"]))
    for index, cluster in enumerate(clusters, 1):
        cluster["cluster_id"] = "C" + str(index).zfill(2)
    return clusters


def build_proposal(tasks, clusters, edges, args):
    task_by_id = {task["instance_id"]: task for task in tasks}
    edge_lookup = {}
    for edge in edges:
        edge_lookup[(edge["left"], edge["right"])] = edge
        edge_lookup[(edge["right"], edge["left"])] = edge

    train = []
    test = []
    used = set()
    groups = []

    for cluster in clusters:
        if len(train) >= args.target_train_count and len(test) >= args.target_test_count:
            break
        selected_train = []
        selected_test = []
        selected_edges = []
        cluster_used = set()

        # Add tasks as explicit high-similarity train/test pairs so no selected
        # test task is orphaned outside the auditable pair_groups section.
        for edge in cluster["top_edges"]:
            if len(selected_train) >= args.max_per_cluster_per_split or len(selected_test) >= args.max_per_cluster_per_split:
                break
            if len(train) >= args.target_train_count or len(test) >= args.target_test_count:
                break
            left = edge["left"]
            right = edge["right"]
            if left in used or right in used or left in cluster_used or right in cluster_used:
                continue
            selected_train.append(left)
            selected_test.append(right)
            selected_edges.append(edge)
            cluster_used.add(left)
            cluster_used.add(right)

        if not selected_train or not selected_test:
            continue

        for item in selected_train:
            train.append(item)
            used.add(item)
        for item in selected_test:
            test.append(item)
            used.add(item)

        groups.append({
            "cluster_id": cluster["cluster_id"],
            "cluster_size": cluster["size"],
            "avg_combined_sim": cluster["avg_combined_sim"],
            "avg_patch_sim": cluster["avg_patch_sim"],
            "repo_counts": cluster["repo_counts"],
            "source_areas": cluster["source_areas"],
            "selected_train_instances": selected_train,
            "selected_test_instances": selected_test,
            "selected_pair_edges": selected_edges,
        })

    return {
        "schema_version": "swebench_embedding_content_matched_split_proposal_v1",
        "selection_policy": {
            "uses_only_original_swebench_fields": True,
            "primary_clustering_fields": ["problem_statement", "patch"],
            "thresholds": thresholds(args),
            "note": "Review before running. This split is generated from embedding similarity over problem_statement and gold patch text only. Each selected test is paired with an explicit selected train neighbor.",
        },
        "train_instances": train[:args.target_train_count],
        "test_instances": test[:args.target_test_count],
        "pair_groups": groups,
        "counts": {
            "train": len(train[:args.target_train_count]),
            "test": len(test[:args.target_test_count]),
            "train_repos": dict(Counter(task_by_id[item]["repo"] for item in train[:args.target_train_count])),
            "test_repos": dict(Counter(task_by_id[item]["repo"] for item in test[:args.target_test_count])),
        },
    }


def build_experiment_manifest(tasks, proposal, args, model, proposal_path, review_path):
    task_by_id = {task["instance_id"]: task for task in tasks}
    template_path = Path(args.manifest_template) if args.manifest_template else None
    template = {}
    if template_path and template_path.exists():
        template = json.loads(template_path.read_text(encoding="utf-8"))
    elif template_path:
        print(f"[warn] manifest template not found: {template_path}; using built-in runtime defaults", file=sys.stderr)

    train = proposal["train_instances"]
    test = proposal["test_instances"]
    train_repos = dict(Counter(task_by_id[item]["repo"] for item in train))
    test_repos = dict(Counter(task_by_id[item]["repo"] for item in test))
    difficulties = sorted({task_by_id[item].get("difficulty") or "unknown" for item in train + test})

    runtime = template.get("runtime") or {
        "patch_backend": "direct_llm",
        "train_arm": "evolving_skill",
        "test_base_arm": "no_skill",
        "test_transfer_arm": "frozen_skill",
        "train_rounds": 2,
        "test_rounds": 1,
        "export_skill_rounds": [1, 2],
        "parallel_instances": 1,
        "patch_gate_max_attempts": 1,
        "value_gate_max_attempts": 1,
        "verifier_max_attempts": 1,
        "verifier_retry_delay_seconds": 30,
        "job_max_attempts": 1,
        "job_retry_delay_seconds": 30,
        "agent_timeout_seconds": 0,
    }
    recommended_environment = template.get("recommended_environment") or {
        "LLM_TIMEOUT_MS": "300000",
        "LLM_PROMPT_MAX_CHARS": "20000",
        "LLM_MAX_TOKENS": "4096",
        "SWEBENCH_LLM_MAX_RETRIES": "1",
    }
    skill_budget = template.get("skill_budget") or {
        "max_rules": 60,
        "max_chars": 12000,
        "priority": ["support_count_desc", "source_order_asc", "rule_text_asc"],
        "strip_task_specifics": True,
    }

    selection_policy = {
        "dataset": args.dataset,
        "split": args.split,
        "difficulty": difficulties[0] if len(difficulties) == 1 else difficulties,
        "train_count": len(train),
        "test_count": len(test),
        "pairing": "Embedding content matched split. Each selected test instance has an explicit selected train neighbor from the same similarity cluster.",
        "uses_only_original_swebench_fields": True,
        "primary_clustering_fields": ["problem_statement", "patch"],
        "secondary_clustering_fields": ["repo", "difficulty", "gold_patch_source_area"],
        "not_used_for_clustering": input_policy()["not_used_for_clustering"],
        "embedding_model": model,
        "thresholds": thresholds(args),
        "repository_counts": {"train": train_repos, "test": test_repos},
        "source_proposal": str(proposal_path),
        "source_review": str(review_path),
        "pair_groups": proposal.get("pair_groups", []),
    }

    return {
        "schema_version": "swebench_skill_transfer_v1",
        "benchmark": "SWE-bench Verified",
        "purpose": "Runner-ready manifest generated from an embedding content matched SWE-bench split. The split uses only original SWE-bench task fields, with primary similarity from problem_statement and gold patch.",
        "selection_policy": selection_policy,
        "runtime": runtime,
        "recommended_environment": recommended_environment,
        "skill_budget": skill_budget,
        "train_instances": train,
        "test_instances": test,
        "instance_notes": {item: task_by_id[item]["problem_summary"] for item in train + test},
    }

def thresholds(args):
    return {
        "same_repo": args.same_repo,
        "same_difficulty": args.same_difficulty,
        "problem_weight": args.problem_weight,
        "patch_weight": args.patch_weight,
        "source_weight": args.source_weight,
        "min_problem_sim": args.min_problem_sim,
        "min_patch_sim": args.min_patch_sim,
        "min_combined_sim": args.min_combined_sim,
        "veto_problem_sim": args.veto_problem_sim,
        "veto_patch_sim": args.veto_patch_sim,
        "min_cluster_size": args.min_cluster_size,
    }


def write_review_md(path, tasks, proposal, edges, clusters):
    task_by_id = {task["instance_id"]: task for task in tasks}
    lines = []
    lines.append("# SWE-bench Embedding 20x20 Proposal Review")
    lines.append("")
    lines.append("Generated only from SWE-bench original task fields. Primary signals are `problem_statement` and gold `patch`; source area is secondary.")
    lines.append("")
    lines.append("## Counts")
    lines.append("")
    lines.append(f"- Train: {len(proposal['train_instances'])}")
    lines.append(f"- Test: {len(proposal['test_instances'])}")
    lines.append(f"- Pair groups: {len(proposal['pair_groups'])}")
    lines.append(f"- Train repos: `{json.dumps(proposal['counts']['train_repos'], ensure_ascii=False)}`")
    lines.append(f"- Test repos: `{json.dumps(proposal['counts']['test_repos'], ensure_ascii=False)}`")
    lines.append("")
    lines.append("## Selected Groups")
    for group in proposal["pair_groups"]:
        lines.append("")
        lines.append(f"### {group['cluster_id']} | avg combined={group['avg_combined_sim']} | avg patch={group['avg_patch_sim']}")
        lines.append("")
        lines.append(f"- Source areas: `{json.dumps(group['source_areas'], ensure_ascii=False)}`")
        lines.append(f"- Train: {', '.join('`' + item + '`' for item in group['selected_train_instances'])}")
        lines.append(f"- Test: {', '.join('`' + item + '`' for item in group['selected_test_instances'])}")
        lines.append("")
        lines.append("| Pair | Problem | Patch | Combined | Evidence |")
        lines.append("| --- | ---: | ---: | ---: | --- |")
        for edge in group.get("selected_pair_edges", [])[:8]:
            evidence = (edge["left_summary"] + " / " + edge["right_summary"]).replace("|", "\\|")[:260]
            lines.append(f"| `{edge['left']}` -> `{edge['right']}` | {edge['problem_sim']:.3f} | {edge['patch_sim']:.3f} | {edge['combined_sim']:.3f} | {evidence} |")
        lines.append("")
        for side, key in [("Train", "selected_train_instances"), ("Test", "selected_test_instances")]:
            lines.append(f"#### {side} Task Summaries")
            lines.append("")
            for instance_id in group[key]:
                task = task_by_id[instance_id]
                lines.append(f"- `{instance_id}`: {task['problem_summary']}")
                lines.append(f"  - Files: {', '.join(task['gold_patch_files'])}")
                if task["gold_patch_changed_line_samples"]:
                    lines.append("  - Patch samples: " + " ; ".join('`' + sample.replace('`', "'")[:160] + '`' for sample in task["gold_patch_changed_line_samples"][:4]))
            lines.append("")
    path.write_text("\n".join(lines).rstrip() + "\n", encoding="utf-8")


def write_json(path, data):
    Path(path).write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def write_csv(path, rows, fields):
    with Path(path).open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=fields)
        writer.writeheader()
        for row in rows:
            writer.writerow({field: json.dumps(row[field], ensure_ascii=False) if isinstance(row.get(field), (list, dict)) else row.get(field) for field in fields})


if __name__ == "__main__":
    main()
