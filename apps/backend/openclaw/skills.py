from __future__ import annotations

import re
from pathlib import Path
from typing import Any

from .models import Skill, SkillSnapshot, new_id, now_iso, to_dict
from .repository import JsonRepository

SIMILARITY_THRESHOLD = 6


class SkillLibrary:
    def __init__(self, repo: JsonRepository, skills_dir: Path, cache_dir: Path):
        self.repo = repo
        self.skills_dir = skills_dir
        self.cache_dir = cache_dir

    def sync_from_disk(self) -> list[dict]:
        self.skills_dir.mkdir(parents=True, exist_ok=True)
        loaded: list[dict] = []
        for path in sorted(self.skills_dir.glob("*.SKILL.md")):
            content = path.read_text(encoding="utf-8")
            skill = self._parse_skill(path, content)
            existing = self.repo.get("skills", skill.id)
            if existing:
                skill.version = int(existing.get("version", 1))
                skill.created_at = existing.get("created_at", skill.created_at)
            loaded.append(self.repo.upsert("skills", to_dict(skill)))
        return loaded

    def all_skills(self) -> list[dict]:
        skills = self.repo.list("skills")
        if not skills:
            skills = self.sync_from_disk()
        return skills

    def global_seed_skills(self) -> list[dict]:
        return [skill for skill in self.all_skills() if skill.get("scope", "global_seed") == "global_seed"]

    def task_skills(self, task_id: str) -> list[dict]:
        return [
            skill
            for skill in self.all_skills()
            if skill.get("scope") == "task" and skill.get("task_id") == task_id and skill.get("status", "active") == "active"
        ]

    def get(self, skill_id: str) -> dict | None:
        skill = self.repo.get("skills", skill_id)
        if skill:
            return skill
        self.sync_from_disk()
        return self.repo.get("skills", skill_id)

    def prepare_task_workspace(self, task_id: str, question: str) -> list[dict]:
        """Create task-scoped skill copies from global seed skills.

        Global SKILL.md files are templates. Execution should use task-scoped skills
        so feedback can modify the task cache without mutating global memory.
        """
        task_skills: list[dict] = []
        for seed in self.global_seed_skills():
            existing = self._find_task_skill(task_id, parent_skill_id=seed["id"], origin="seed_snapshot")
            if existing:
                task_skills.append(existing)
                continue
            task_skill = Skill(
                id=new_id("taskskill"),
                name=seed["name"],
                description=seed.get("description", ""),
                tags=seed.get("tags", []),
                version=int(seed.get("version", 1)),
                scope="task",
                task_id=task_id,
                parent_skill_id=seed["id"],
                origin="seed_snapshot",
                status="active",
                quality_score=float(seed.get("quality_score", 0.0)),
                source_path=seed.get("source_path"),
                content=seed.get("content", ""),
                algorithm_metadata={
                    "algorithm": "task_skill_workspace_v0",
                    "source": "global_seed_skill",
                    "question_preview": question[:180],
                },
            )
            task_skills.append(self.repo.upsert("skills", to_dict(task_skill)))
        return self.snapshot_for_task(task_id)

    def snapshot_for_task(self, task_id: str) -> list[dict]:
        snapshots: list[dict] = []
        task_cache = self.cache_dir / "tasks" / task_id / "skills"
        task_cache.mkdir(parents=True, exist_ok=True)
        for skill in self.task_skills(task_id):
            cache_path = task_cache / f"{skill['id']}.SKILL.md"
            cache_path.write_text(skill.get("content", ""), encoding="utf-8")
            existing = self._find_snapshot(task_id, skill["id"])
            snapshot = SkillSnapshot(
                id=existing.get("id") if existing else new_id("snapshot"),
                task_id=task_id,
                skill_id=skill["id"],
                skill_version=int(skill.get("version", 1)),
                content=skill.get("content", ""),
                cache_path=str(cache_path),
                source_skill_id=skill.get("parent_skill_id"),
            )
            snapshots.append(self.repo.upsert("skill_snapshots", to_dict(snapshot)))
        return snapshots

    def recommend(
        self,
        goal: str,
        limit: int = 3,
        task_id: str | None = None,
        allow_create: bool = True,
    ) -> list[dict]:
        tokens = set(_tokenize(goal))
        query_tags = set(_infer_tags(goal))
        ranked: list[tuple[int, dict]] = []
        candidates = self.task_skills(task_id) if task_id else self.global_seed_skills()
        for skill in candidates:
            tagset = set(skill.get("tags", []))
            haystack = " ".join(
                [
                    skill.get("name", ""),
                    skill.get("description", ""),
                    " ".join(skill.get("tags", [])),
                    skill.get("content", ""),
                ]
            ).lower()
            score = sum(3 for token in tokens if token and token in haystack)
            score += sum(2 for tag in skill.get("tags", []) if tag.lower() in goal.lower())
            score += 6 * len(query_tags.intersection(tagset))
            if _is_local_recommendation_goal(goal):
                score += 16 if tagset.intersection({"travel", "local", "shanghai", "recommendation", "itinerary"}) else 0
            if _is_direct_user_answer_goal(goal):
                score += 5 if tagset.intersection({"output", "summary", "recommendation"}) else 0
            if _has_any(goal, ["理解", "目标", "约束", "需求", "确认"]):
                score += 8 if tagset.intersection({"goal", "planning", "requirement"}) else 0
            if _has_any(goal, ["规划", "方案", "拆解"]):
                score += 4 if tagset.intersection({"planning", "goal"}) else 0
            if _has_any(goal, ["实现", "开发", "代码", "接口", "后端", "前端", "小程序", "unity"]):
                score += 5 if tagset.intersection({"code", "backend", "frontend", "api", "implementation"}) else 0
            if _has_any(goal, ["反馈", "修正", "评价", "错误", "复核"]):
                score += 5 if tagset.intersection({"repair", "review", "feedback", "validation"}) else 0
            if _has_any(goal, ["结构", "总结", "展示", "输出", "页面"]):
                score += 4 if tagset.intersection({"structure", "summary", "output"}) else 0
            ranked.append((score, skill))
        ranked.sort(key=lambda item: (-item[0], item[1].get("id", "")))

        if allow_create and task_id and (not ranked or ranked[0][0] < SIMILARITY_THRESHOLD):
            created = self._find_generated_skill_for_goal(task_id, goal)
            if not created:
                created = self.create_task_skill_from_gap(
                    task_id=task_id,
                    goal=goal,
                    best_score=ranked[0][0] if ranked else 0,
                )
            ranked.append((SIMILARITY_THRESHOLD, created))

        ranked.sort(key=lambda item: (-item[0], item[1].get("id", "")))
        return [
            {
                **skill,
                "recommendation_score": score,
                "recommendation_reason": _reason_for(skill, score, goal),
            }
            for score, skill in ranked[:limit]
        ]

    def create_task_skill_from_gap(self, task_id: str, goal: str, best_score: float) -> dict:
        name = _task_skill_name(goal)
        content = _generated_skill_content(
            skill_id="pending",
            name=name,
            goal=goal,
            mode="new_task_skill",
            algorithm="keyword_similarity_threshold_v0",
        )
        skill_id = new_id("taskskill")
        content = content.replace("id: pending", f"id: {skill_id}")
        skill = Skill(
            id=skill_id,
            name=name,
            description=f"Task-scoped skill generated because existing skills did not match this goal well enough: {goal}",
            tags=_infer_tags(goal),
            version=1,
            scope="task",
            task_id=task_id,
            origin="generated_for_task",
            status="active",
            quality_score=0.0,
            content=content,
            algorithm_metadata={
                "algorithm": "keyword_similarity_threshold_v0",
                "similarity_threshold": SIMILARITY_THRESHOLD,
                "best_existing_score": best_score,
                "created_reason": "no_relevant_skill",
                "goal": goal,
            },
        )
        saved = self.repo.upsert("skills", to_dict(skill))
        self._write_task_skill_file(task_id, saved)
        self.snapshot_for_task(task_id)
        return saved

    def optimize_cached_skill(
        self,
        task_id: str,
        skill_id: str,
        feedback_summary: str,
        enhancement_tags: list[str],
    ) -> dict:
        skill = self.get(skill_id)
        if not skill:
            raise KeyError(f"Skill not found: {skill_id}")
        task_cache = self.cache_dir / "tasks" / task_id / "skills"
        task_cache.mkdir(parents=True, exist_ok=True)
        cache_path = task_cache / f"{skill_id}.SKILL.md"
        base = cache_path.read_text(encoding="utf-8") if cache_path.exists() else skill.get("content", "")
        before_summary = _summarize_skill_content(base)
        patch = (
            "\n\n## Feedback Optimization Patch\n"
            f"- Updated at: {now_iso()}\n"
            "- Algorithm: feedback_repair_prompt_v0\n"
            f"- Feedback summary: {feedback_summary}\n"
            f"- Enhancement tags: {', '.join(enhancement_tags)}\n"
        )
        optimized = base + patch
        after_summary = _summarize_skill_content(optimized)
        cache_path.write_text(optimized, encoding="utf-8")
        if skill.get("scope") == "task":
            updated = {
                **skill,
                "content": optimized,
                "version": int(skill.get("version", 1)) + 1,
                "origin": "feedback_optimized",
                "updated_at": now_iso(),
                "algorithm_metadata": {
                    **skill.get("algorithm_metadata", {}),
                    "last_update_algorithm": "feedback_repair_prompt_v0",
                    "last_feedback_summary": feedback_summary,
                    "last_enhancement_tags": enhancement_tags,
                },
            }
            self.repo.upsert("skills", updated)
            self.snapshot_for_task(task_id)
        return {
            "mode": "skill_optimize",
            "skill_id": skill_id,
            "cache_path": str(cache_path),
            "enhancement_tags": enhancement_tags,
            "before_summary": before_summary,
            "after_summary": after_summary,
            "reason": feedback_summary,
        }

    def trace_to_skill_patch(
        self,
        task_id: str,
        skill_id: str,
        trace_summary: str,
        enhancement_tags: list[str],
    ) -> dict:
        source_skill = self.get(skill_id)
        if not source_skill:
            raise KeyError(f"Skill not found: {skill_id}")
        patch_dir = self.cache_dir / "tasks" / task_id / "skill_patches"
        patch_dir.mkdir(parents=True, exist_ok=True)
        patch_id = new_id("skill_patch")
        path = patch_dir / f"{patch_id}.SKILL.md"
        distilled_skill_id = new_id("taskskill")
        distilled_name = f"Distilled {source_skill.get('name', 'Skill')}"
        distilled_content = _generated_skill_content(
            skill_id=distilled_skill_id,
            name=distilled_name,
            goal=trace_summary,
            mode="trace_distilled_skill",
            algorithm="trace_distillation_prompt_v0",
        )
        content = (
            "# Trace-to-Skill Patch\n\n"
            f"source_skill: {skill_id}\n"
            f"distilled_skill: {distilled_skill_id}\n"
            f"created_at: {now_iso()}\n"
            f"enhancement_tags: {', '.join(enhancement_tags)}\n\n"
            "## Useful Trace Pattern\n\n"
            f"{trace_summary}\n"
        )
        path.write_text(content, encoding="utf-8")
        distilled = Skill(
            id=distilled_skill_id,
            name=distilled_name,
            description="Task-scoped skill distilled from a good execution trace.",
            tags=list(dict.fromkeys([*source_skill.get("tags", []), "trace", "distilled"]))[:8],
            version=1,
            scope="task",
            task_id=task_id,
            parent_skill_id=skill_id,
            origin="trace_distilled",
            status="active",
            quality_score=1.0,
            content=distilled_content,
            algorithm_metadata={
                "algorithm": "trace_distillation_prompt_v0",
                "source_execution_trace_summary": trace_summary,
                "enhancement_tags": enhancement_tags,
                "patch_path": str(path),
            },
        )
        saved = self.repo.upsert("skills", to_dict(distilled))
        self._write_task_skill_file(task_id, saved)
        self.snapshot_for_task(task_id)
        return {
            "mode": "trace_to_skill",
            "skill_id": skill_id,
            "new_skill_id": distilled_skill_id,
            "patch_id": patch_id,
            "cache_path": str(path),
            "enhancement_tags": enhancement_tags,
            "before_summary": _summarize_skill_content(source_skill.get("content", "")),
            "after_summary": _summarize_skill_content(distilled_content),
            "reason": "Good feedback produced a useful trace pattern for distillation.",
        }

    def _parse_skill(self, path: Path, content: str) -> Skill:
        title = path.stem.replace(".SKILL", "")
        skill_id = _meta(content, "id") or title
        name = _meta(content, "name") or title.replace("_", " ").title()
        tags = [tag.strip() for tag in (_meta(content, "tags") or "").split(",") if tag.strip()]
        description = _first_section_text(content) or name
        return Skill(
            id=skill_id,
            name=name,
            description=description,
            tags=tags,
            scope="global_seed",
            origin="seed",
            source_path=str(path),
            content=content,
        )

    def _find_task_skill(
        self,
        task_id: str,
        parent_skill_id: str | None = None,
        origin: str | None = None,
    ) -> dict | None:
        for skill in self.task_skills(task_id):
            if parent_skill_id and skill.get("parent_skill_id") != parent_skill_id:
                continue
            if origin and skill.get("origin") != origin:
                continue
            return skill
        return None

    def _find_snapshot(self, task_id: str, skill_id: str) -> dict | None:
        for snapshot in self.repo.all_by("skill_snapshots", "task_id", task_id):
            if snapshot.get("skill_id") == skill_id:
                return snapshot
        return None

    def _find_generated_skill_for_goal(self, task_id: str, goal: str) -> dict | None:
        for skill in self.task_skills(task_id):
            metadata = skill.get("algorithm_metadata", {})
            if skill.get("origin") == "generated_for_task" and metadata.get("goal") == goal:
                return skill
        return None

    def _write_task_skill_file(self, task_id: str, skill: dict[str, Any]) -> Path:
        task_cache = self.cache_dir / "tasks" / task_id / "skills"
        task_cache.mkdir(parents=True, exist_ok=True)
        path = task_cache / f"{skill['id']}.SKILL.md"
        path.write_text(skill.get("content", ""), encoding="utf-8")
        self.repo.upsert("skills", {**skill, "source_path": str(path), "updated_at": now_iso()})
        return path


def _meta(content: str, key: str) -> str | None:
    pattern = re.compile(rf"^{re.escape(key)}:\s*(.+)$", re.MULTILINE)
    match = pattern.search(content)
    return match.group(1).strip() if match else None


def _first_section_text(content: str) -> str:
    lines = []
    capture = False
    for line in content.splitlines():
        if line.startswith("## Purpose"):
            capture = True
            continue
        if capture and line.startswith("## "):
            break
        if capture and line.strip():
            lines.append(line.strip("- "))
    return " ".join(lines[:3])


def _tokenize(text: str) -> list[str]:
    words = re.findall(r"[A-Za-z0-9_]+|[\u4e00-\u9fff]{2,}", text.lower())
    return words


def _has_any(text: str, keywords: list[str]) -> bool:
    lowered = text.lower()
    return any(keyword.lower() in lowered for keyword in keywords)


def _infer_tags(goal: str) -> list[str]:
    tags: list[str] = []
    keyword_tags = [
        ("目标", "goal"),
        ("需求", "requirement"),
        ("规划", "planning"),
        ("后端", "backend"),
        ("前端", "frontend"),
        ("小程序", "miniprogram"),
        ("unity", "unity"),
        ("反馈", "feedback"),
        ("执行", "execution"),
        ("数据", "data"),
        ("结构", "structure"),
        ("推荐", "recommendation"),
        ("去哪玩", "travel"),
        ("怎么玩", "travel"),
        ("路线", "itinerary"),
        ("攻略", "itinerary"),
        ("上海", "shanghai"),
        ("5.20", "date"),
        ("520", "date"),
        ("约会", "date"),
        ("简单", "leisure"),
        ("玩", "leisure"),
    ]
    lowered = goal.lower()
    for keyword, tag in keyword_tags:
        if keyword.lower() in lowered:
            tags.append(tag)
    return list(dict.fromkeys(tags or ["task", "generated", "skill"]))[:8]


def _task_skill_name(goal: str) -> str:
    compact = re.sub(r"\s+", " ", goal).strip()
    return f"Task Skill: {compact[:28]}"


def _generated_skill_content(skill_id: str, name: str, goal: str, mode: str, algorithm: str) -> str:
    return (
        f"# {name}\n\n"
        f"id: {skill_id}\n"
        f"name: {name}\n"
        f"tags: {', '.join(_infer_tags(goal))}\n\n"
        "## Purpose\n\n"
        f"Support this task-specific goal: {goal}\n\n"
        "## Algorithm Metadata\n\n"
        f"- Mode: {mode}\n"
        f"- Algorithm: {algorithm}\n"
        "- Future LLM hook: replace this deterministic draft with model-generated distillation or repair.\n\n"
        "## Output Contract\n\n"
        "- Understand the subtask goal\n"
        "- Select relevant actions\n"
        "- Produce traceable intermediate output\n"
        "- Preserve feedback signals for later skill evolution\n"
    )


def _summarize_skill_content(content: str) -> str:
    lines = [line.strip() for line in content.splitlines() if line.strip()]
    useful = [line for line in lines if not line.startswith("id:") and not line.startswith("tags:")]
    return " ".join(useful[:6])[:420]


def _reason_for(skill: dict, score: int, goal: str) -> str:
    tag_text = ", ".join(skill.get("tags", [])[:3])
    if skill.get("origin") == "generated_for_task":
        return "现有 skill 相似度不足，已为当前 Task 自动新建任务级 skill。"
    if _is_local_recommendation_goal(goal) and set(skill.get("tags", [])).intersection({"travel", "local", "shanghai", "recommendation"}):
        return f"命中出行/本地推荐意图，适合生成用户可直接使用的简单推荐；score={score}，标签：{tag_text}"
    if score <= 0:
        return f"作为任务级兜底能力，可辅助处理该子任务；标签：{tag_text}"
    return f"按关键词、意图标签和 task-scope skill 相似度排序；score={score}，标签：{tag_text}"


def _is_local_recommendation_goal(goal: str) -> bool:
    lowered = goal.lower()
    has_place = any(keyword in lowered for keyword in ["上海", "shanghai"])
    has_recommendation = any(keyword in lowered for keyword in ["去哪玩", "怎么玩", "推荐", "路线", "攻略", "玩"])
    return has_place and has_recommendation


def _is_direct_user_answer_goal(goal: str) -> bool:
    lowered = goal.lower()
    return any(keyword in lowered for keyword in ["生成用户可直接使用的答案", "帮我写", "推荐", "去哪玩", "文案", "answer", "recommend"])
