from __future__ import annotations

import threading
import time
from pathlib import Path
from typing import Any

from .models import (
    Execution,
    Feedback,
    FinalEvaluation,
    PlanRevision,
    SkillUpgradeEvent,
    Subtask,
    Task,
    Trace,
    new_id,
    now_iso,
    to_dict,
)
from .planner import TaskPlanner
from .repository import JsonRepository
from .skills import SkillLibrary


class OpenClawEngine:
    def __init__(self, repo: JsonRepository, skills: SkillLibrary, cache_dir: Path):
        self.repo = repo
        self.skills = skills
        self.cache_dir = cache_dir
        self.planner = TaskPlanner()
        self._execution_threads: dict[str, threading.Thread] = {}

    def create_task(self, question: str) -> dict[str, Any]:
        question = question.strip()
        if not question:
            raise ValueError("question is required")
        task = Task(id=new_id("task"), question=question, status="planning")
        self.repo.upsert("tasks", to_dict(task))
        self.skills.prepare_task_workspace(task.id, question)
        goals = self.planner.plan(question)
        revision = self._create_plan_revision(task.id, goals, source="planner", previous_revision_id=None)
        subtasks = self._create_subtasks_for_plan(task.id, revision["id"], goals)
        self.repo.update(
            "tasks",
            task.id,
            {
                "subtask_ids": [subtask["id"] for subtask in subtasks],
                "current_plan_revision_id": revision["id"],
                "status": "running",
                "current_subtask_index": 0,
                "updated_at": now_iso(),
            },
        )
        return self.task_detail(task.id)

    def task_detail(self, task_id: str) -> dict[str, Any]:
        task = self._require("tasks", task_id)
        subtasks = self._current_subtasks(task)
        skills_by_id = {skill["id"]: skill for skill in self.skills.all_skills()}
        snapshots = self.repo.all_by("skill_snapshots", "task_id", task_id)
        feedback = self.repo.all_by("feedback", "task_id", task_id)
        executions = self.repo.all_by("executions", "task_id", task_id)
        plan_revisions = sorted(
            self.repo.all_by("plan_revisions", "task_id", task_id),
            key=lambda item: item.get("revision_number", 0),
        )
        skill_upgrades = sorted(
            self.repo.all_by("skill_upgrade_events", "task_id", task_id),
            key=lambda item: item.get("created_at", ""),
        )
        enriched_subtasks = []
        for subtask in subtasks:
            recommended = self.skills.recommend(subtask["goal"], task_id=task_id, allow_create=False)
            recommended_by_id = {skill["id"]: skill for skill in recommended}
            candidates = [
                recommended_by_id.get(skill_id, skills_by_id[skill_id])
                for skill_id in subtask.get("candidate_skill_ids", [])
                if skill_id in skills_by_id
            ]
            enriched_subtasks.append({**subtask, "candidate_skills": candidates})
        return {
            "task": task,
            "subtasks": enriched_subtasks,
            "snapshots": snapshots,
            "executions": executions,
            "feedback": feedback,
            "plan_revisions": plan_revisions,
            "skill_upgrades": skill_upgrades,
        }

    def edit_execution_plan(self, task_id: str, plan_text: str) -> dict[str, Any]:
        task = self._require("tasks", task_id)
        goals = self._parse_plan_text(plan_text)
        if not goals:
            raise ValueError("plan_text must include at least one subtask")
        revision = self._create_plan_revision(
            task_id,
            goals,
            source="user_edit",
            previous_revision_id=task.get("current_plan_revision_id"),
        )
        for subtask_id in task.get("subtask_ids", []):
            existing = self.repo.get("subtasks", subtask_id)
            if existing and existing.get("status") not in {"completed", "superseded"}:
                self.repo.update("subtasks", subtask_id, {"status": "superseded", "updated_at": now_iso()})
        subtasks = self._create_subtasks_for_plan(task_id, revision["id"], goals)
        self.repo.update(
            "tasks",
            task_id,
            {
                "subtask_ids": [subtask["id"] for subtask in subtasks],
                "current_plan_revision_id": revision["id"],
                "current_subtask_index": 0,
                "status": "running",
                "updated_at": now_iso(),
            },
        )
        return self.task_detail(task_id)

    def update_skill_usage(
        self,
        subtask_id: str,
        skill_id: str,
        must_use_first: bool = True,
        instructions: str = "",
    ) -> dict[str, Any]:
        subtask = self._require("subtasks", subtask_id)
        self._require("skills", skill_id)
        policy = {
            "mode": "must_use_first" if must_use_first else "preferred",
            "skill_id": skill_id,
            "instructions": instructions,
            "updated_at": now_iso(),
        }
        return self.repo.update(
            "subtasks",
            subtask_id,
            {
                "selected_skill_id": skill_id,
                "skill_usage_policy": policy,
                "status": "skill_selection" if subtask.get("status") == "pending" else subtask.get("status"),
                "updated_at": now_iso(),
            },
        )

    def recommend_for_subtask(self, subtask_id: str) -> list[dict[str, Any]]:
        subtask = self._require("subtasks", subtask_id)
        recommendations = self.skills.recommend(subtask["goal"], task_id=subtask["task_id"])
        self.repo.update(
            "subtasks",
            subtask_id,
            {
                "candidate_skill_ids": [skill["id"] for skill in recommendations],
                "status": "skill_selection",
                "updated_at": now_iso(),
            },
        )
        return recommendations

    def select_skill(self, subtask_id: str, skill_id: str | None) -> dict[str, Any]:
        subtask = self._require("subtasks", subtask_id)
        if not skill_id:
            recommendations = self.skills.recommend(subtask["goal"], task_id=subtask["task_id"])
            skill_id = recommendations[0]["id"]
        self._require("skills", skill_id)
        return self.repo.update(
            "subtasks",
            subtask_id,
            {"selected_skill_id": skill_id, "status": "skill_selection", "updated_at": now_iso()},
        )

    def start_execution(self, subtask_id: str, skill_id: str | None = None) -> dict[str, Any]:
        subtask = self._require("subtasks", subtask_id)
        task = self._require("tasks", subtask["task_id"])
        selected_skill_id = skill_id or subtask.get("selected_skill_id")
        if not selected_skill_id:
            recommendations = self.skills.recommend(subtask["goal"], task_id=task["id"])
            selected_skill_id = recommendations[0]["id"]
        skill = self._require("skills", selected_skill_id)
        execution = Execution(
            id=new_id("execution"),
            task_id=task["id"],
            subtask_id=subtask_id,
            skill_id=selected_skill_id,
        )
        self.repo.upsert("executions", to_dict(execution))
        self.repo.update(
            "subtasks",
            subtask_id,
            {
                "selected_skill_id": selected_skill_id,
                "execution_id": execution.id,
                "status": "running",
                "updated_at": now_iso(),
            },
        )
        thread = threading.Thread(
            target=self._run_execution,
            args=(execution.id, subtask, skill),
            daemon=True,
        )
        self._execution_threads[execution.id] = thread
        thread.start()
        return self._require("executions", execution.id)

    def stream_execution_events(self, execution_id: str):
        seen = 0
        while True:
            execution = self._require("executions", execution_id)
            traces = sorted(self.repo.all_by("traces", "execution_id", execution_id), key=lambda item: item["step_index"])
            for trace in traces[seen:]:
                seen += 1
                yield {"event": "trace", "data": trace}
            if execution.get("status") in {"completed", "failed"} and seen >= len(traces):
                yield {"event": "execution_complete", "data": execution}
                break
            time.sleep(0.35)

    def submit_feedback(
        self,
        subtask_id: str,
        rating: str,
        reasons: list[str] | None = None,
        comment: str = "",
        source: str = "user",
        is_explicit: bool = True,
        checkpoint_status: str = "ready",
        checkpoint_reasons: list[str] | None = None,
        refinement_instructions: str = "",
    ) -> dict[str, Any]:
        subtask = self._require("subtasks", subtask_id)
        execution_id = subtask.get("execution_id")
        checkpoint_reasons = checkpoint_reasons or []
        classification = self._classify_feedback(rating, reasons or [], comment, checkpoint_status, checkpoint_reasons)
        direction = self._evolution_direction(rating, reasons or [], checkpoint_status, refinement_instructions)
        feedback = Feedback(
            id=new_id("feedback"),
            task_id=subtask["task_id"],
            subtask_id=subtask_id,
            execution_id=execution_id,
            rating=rating,
            reasons=reasons or [],
            comment=comment,
            source=source,
            is_explicit=is_explicit,
            checkpoint_status=checkpoint_status,
            checkpoint_reasons=checkpoint_reasons,
            refinement_instructions=refinement_instructions,
            classification=classification,
            evolution_direction=direction,
        )
        self.repo.upsert("feedback", to_dict(feedback))
        enhancement_tags = self._enhancement_tags(rating, reasons or [])
        skill_update = {}
        if subtask.get("selected_skill_id"):
            if rating == "bad":
                skill_update = self.skills.optimize_cached_skill(
                    subtask["task_id"],
                    subtask["selected_skill_id"],
                    classification,
                    enhancement_tags,
                )
            elif rating == "good":
                traces = self.repo.all_by("traces", "execution_id", execution_id) if execution_id else []
                trace_summary = " / ".join(trace["action"] for trace in traces[-3:]) or "子任务执行路径表现稳定。"
                skill_update = self.skills.trace_to_skill_patch(
                    subtask["task_id"],
                    subtask["selected_skill_id"],
                    trace_summary,
                    enhancement_tags,
                )
            else:
                skill_update = {
                    "mode": "feedback_logged",
                    "skill_id": subtask.get("selected_skill_id"),
                    "enhancement_tags": enhancement_tags,
                }
        skill_upgrade = self._record_skill_upgrade_event(subtask, to_dict(feedback), skill_update, direction)
        checkpoint = {
            "status": checkpoint_status,
            "reasons": checkpoint_reasons,
            "refinement_instructions": refinement_instructions,
            "feedback_id": feedback.id,
            "updated_at": now_iso(),
        }
        if checkpoint_status != "ready":
            updated_subtask = self.repo.update(
                "subtasks",
                subtask_id,
                {
                    "status": "skill_selection",
                    "checkpoint": checkpoint,
                    "enhancement_tags": enhancement_tags,
                    "updated_at": now_iso(),
                },
            )
            task = self._require("tasks", subtask["task_id"])
            return {
                "feedback": to_dict(feedback),
                "classification": classification,
                "evolution_direction": direction,
                "skill_update": skill_update,
                "skill_upgrade": skill_upgrade,
                "subtask": updated_subtask,
                "task": task,
            }
        updated_subtask = self.repo.update(
            "subtasks",
            subtask_id,
            {
                "status": "completed",
                "checkpoint": checkpoint,
                "enhancement_tags": enhancement_tags,
                "updated_at": now_iso(),
            },
        )
        task = self._advance_task(subtask["task_id"])
        return {
            "feedback": to_dict(feedback),
            "classification": classification,
            "evolution_direction": direction,
            "skill_update": skill_update,
            "skill_upgrade": skill_upgrade,
            "subtask": updated_subtask,
            "task": task,
        }

    def submit_final_evaluation(self, task_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        task = self._require("tasks", task_id)
        final = FinalEvaluation(
            id=new_id("final_eval"),
            task_id=task_id,
            useful=str(payload.get("useful", "")),
            goal_match=str(payload.get("goal_match", "")),
            improve_next_time=str(payload.get("improve_next_time", "")),
            most_helpful=str(payload.get("most_helpful", "")),
            unnecessary_or_wrong=str(payload.get("unnecessary_or_wrong", "")),
        )
        self.repo.upsert("final_evaluations", to_dict(final))
        global_review = self._global_skill_update_review(task_id)
        updated = self.repo.update(
            "tasks",
            task_id,
            {
                "status": "completed",
                "final_evaluation_id": final.id,
                "global_review": global_review,
                "updated_at": now_iso(),
            },
        )
        return {"task": updated, "final_evaluation": to_dict(final), "global_review": global_review}

    def unity_state(self, task_id: str) -> dict[str, Any]:
        detail = self.task_detail(task_id)
        task = detail["task"]
        subtasks = detail["subtasks"]
        current = None
        if subtasks:
            index = min(int(task.get("current_subtask_index", 0)), len(subtasks) - 1)
            current = subtasks[index]
        execution = None
        traces = []
        if current and current.get("execution_id"):
            execution = self.repo.get("executions", current["execution_id"])
            traces = sorted(self.repo.all_by("traces", "execution_id", current["execution_id"]), key=lambda item: item["step_index"])
        last_trace = traces[-1] if traces else None
        return {
            "schema_version": "unity_state.v1",
            "task_id": task_id,
            "task_status": task.get("status"),
            "progress": {
                "current_index": task.get("current_subtask_index", 0),
                "total": len(subtasks),
                "percent": round(((task.get("current_subtask_index", 0) + 1) / len(subtasks)) * 100, 2) if subtasks else 0,
            },
            "current_subtask": current,
            "execution": execution,
            "character_state": last_trace.get("character_state") if last_trace else "idle",
            "last_action": last_trace.get("action") if last_trace else "等待任务开始",
            "checkpoint": current.get("checkpoint", {}) if current else {},
            "skill_usage_policy": current.get("skill_usage_policy", {}) if current else {},
            "game_map": self._unity_game_map(task, subtasks, current, last_trace),
            "unity_events": self._unity_events(task_id, current, execution, last_trace),
        }

    def skill_library_view(self, task_id: str | None = None) -> dict[str, Any]:
        skills = self.skills.all_skills()
        if task_id:
            scoped = [skill for skill in skills if skill.get("task_id") == task_id or skill.get("scope") == "global_seed"]
        else:
            scoped = skills
        cards = []
        for skill in scoped:
            metrics = self._skill_metrics(skill["id"])
            category = self._skill_category(skill, metrics, task_id)
            cards.append(
                {
                    **skill,
                    "library_category": category,
                    "steps": self._skill_steps(skill),
                    "workflow": self._skill_workflow(skill),
                    "metrics": metrics,
                }
            )
        return {
            "task_id": task_id,
            "categories": {
                "your_skill": [item for item in cards if item["library_category"] == "your_skill"],
                "core": [item for item in cards if item["library_category"] == "core"],
                "less_used": [item for item in cards if item["library_category"] == "less_used"],
                "locked": [item for item in cards if item["library_category"] == "locked"],
            },
            "skills": cards,
        }

    def _run_execution(self, execution_id: str, subtask: dict[str, Any], skill: dict[str, Any]) -> None:
        try:
            steps = self._execution_steps(subtask, skill)
            trace_ids: list[str] = []
            for index, step in enumerate(steps, start=1):
                time.sleep(0.7)
                trace = Trace(
                    id=new_id("trace"),
                    execution_id=execution_id,
                    step_index=index,
                    thinking_summary=step["thinking_summary"],
                    action=step["action"],
                    character_state=step["character_state"],
                    payload=step.get("payload", {}),
                )
                self.repo.upsert("traces", to_dict(trace))
                trace_ids.append(trace.id)
                self.repo.update("executions", execution_id, {"trace_ids": trace_ids})
            task = self._require("tasks", subtask["task_id"])
            result = self._result_for(task, subtask, skill)
            summary = {
                "subtask_goal": subtask["goal"],
                "used_skill": skill["name"],
                "user_answer": result,
                "execution_trace_summary": [step["action"] for step in steps],
                "system_errors_and_repairs": [],
            }
            self.repo.update(
                "executions",
                execution_id,
                {"status": "completed", "ended_at": now_iso(), "result": result, "trace_ids": trace_ids},
            )
            self.repo.update(
                "subtasks",
                subtask["id"],
                {"status": "waiting_feedback", "result": result, "user_answer": result, "summary": summary, "updated_at": now_iso()},
            )
        except Exception as exc:
            self.repo.update(
                "executions",
                execution_id,
                {"status": "failed", "ended_at": now_iso(), "error": str(exc), "repair_log": ["MVP 自动记录失败，等待人工重试。"]},
            )
            self.repo.update("subtasks", subtask["id"], {"status": "failed", "updated_at": now_iso()})

    def _execution_steps(self, subtask: dict[str, Any], skill: dict[str, Any]) -> list[dict[str, Any]]:
        usage_policy = subtask.get("skill_usage_policy", {})
        first_action = f"调用 Skill Recommendation 结果并选择 {skill['id']}。"
        if usage_policy.get("mode") == "must_use_first":
            first_action = f"按用户指定，必须先使用 {skill['id']}；说明：{usage_policy.get('instructions') or '无'}。"
        return [
            {
                "thinking_summary": "当前需要判断用户目标和现有 skill 是否匹配。",
                "action": first_action,
                "character_state": "thinking_to_selecting",
            },
            {
                "thinking_summary": "需要从任务临时缓存读取 skill 快照，避免直接污染全局 skill。",
                "action": f"加载 {skill['name']} 的 SkillSnapshot 并创建 Execution。",
                "character_state": "selecting_to_preparing",
            },
            {
                "thinking_summary": "将子任务目标转成可交付结果，并保留每一步 trace。",
                "action": f"Agent 使用 {skill['name']} 执行子任务：{subtask['goal']}",
                "character_state": "executing",
            },
            {
                "thinking_summary": "需要检查阶段结果是否足够进入用户评价和 skill 进化流程。",
                "action": "生成 Subtask Result、Execution Trace Summary 和系统修正记录。",
                "character_state": "reviewing_to_done",
            },
        ]

    def _result_for(self, task: dict[str, Any], subtask: dict[str, Any], skill: dict[str, Any]) -> str:
        question = task.get("question", "")
        goal = subtask.get("goal", "")
        if "明确用户需求与限制" in goal:
            return _requirements_answer(question)
        if _is_shanghai_recommendation(question) or _is_shanghai_recommendation(goal):
            return _shanghai_simple_recommendation(question)
        if _is_direct_answer_request(question) or _is_direct_answer_request(goal):
            return (
                f"我会围绕你的原始问题来回答：{question}\n\n"
                "简单建议：先给出最直接的结论，再补 2-3 个可选方案，每个方案只说明适合谁、为什么适合、下一步怎么做。"
            )
        return (
            f"围绕原始目标「{question}」，本步骤完成了：{subtask['goal']}。\n"
            f"使用 skill：{skill['name']}。\n"
            "这是给用户看的阶段结果；执行流和 trace 只作为系统日志保留。"
        )

    def _advance_task(self, task_id: str) -> dict[str, Any]:
        task = self._require("tasks", task_id)
        subtasks = self._current_subtasks(task)
        completed = [item for item in subtasks if item.get("status") == "completed"]
        if len(completed) == len(subtasks):
            final_result = _compose_final_result(subtasks)
            return self.repo.update(
                "tasks",
                task_id,
                {"status": "awaiting_final_evaluation", "final_result": final_result, "updated_at": now_iso()},
            )
        next_index = len(completed)
        if next_index < len(subtasks):
            next_subtask = subtasks[next_index]
            recommendations = self.skills.recommend(next_subtask["goal"], task_id=task_id)
            self.repo.update(
                "subtasks",
                next_subtask["id"],
                {
                    "status": "skill_selection",
                    "candidate_skill_ids": [skill["id"] for skill in recommendations],
                    "updated_at": now_iso(),
                },
            )
        return self.repo.update(
            "tasks",
            task_id,
            {"status": "running", "current_subtask_index": next_index, "updated_at": now_iso()},
        )

    def _classify_feedback(
        self,
        rating: str,
        reasons: list[str],
        comment: str,
        checkpoint_status: str = "ready",
        checkpoint_reasons: list[str] | None = None,
    ) -> str:
        checkpoint_reasons = checkpoint_reasons or []
        if checkpoint_status != "ready":
            return "checkpoint_not_ready:" + ",".join(checkpoint_reasons or ["unspecified"])
        if rating == "good":
            return "positive_trace_pattern"
        if rating == "normal":
            return "neutral_preference_signal"
        if reasons:
            return "negative_feedback:" + ",".join(reasons)
        if comment:
            return "negative_feedback:free_text"
        return "negative_feedback:unspecified"

    def _evolution_direction(
        self,
        rating: str,
        reasons: list[str],
        checkpoint_status: str = "ready",
        refinement_instructions: str = "",
    ) -> str:
        if checkpoint_status != "ready":
            return f"暂停进入下一步，按用户 refinement instructions 重新调整当前子任务：{refinement_instructions or '未填写'}。"
        if rating == "good":
            return "保留本轮有效 trace，并尝试提取可复用 skill patch。"
        if rating == "normal":
            return "记录用户偏好，后续推荐时降低不确定性。"
        reason_text = ", ".join(reasons) if reasons else "用户不满意但未选择原因"
        return f"优化当前 cache skill，优先修复：{reason_text}。"

    def _enhancement_tags(self, rating: str, reasons: list[str]) -> list[str]:
        mapping = {
            "Goal Mismatch": "Better Goal Understanding",
            "Wrong Content": "Better Factual Control",
            "Style Mismatch": "Better User Preference Alignment",
            "Poor Structure": "Better Output Structure",
            "Too Complex": "Better Simplicity Control",
            "Too Simple": "Better Detail Calibration",
            "Wrong Format": "Better Format Following",
            "Missing Key Points": "Better Key Point Coverage",
            "Tool Misuse": "Better Tool Selection",
            "Other": "Better Feedback Adaptation",
        }
        tags = [mapping[reason] for reason in reasons if reason in mapping]
        if rating == "good":
            tags = ["Better Goal Understanding", "Better Output Structure", "Better User Preference Alignment"]
        if rating == "normal":
            tags = ["Better User Preference Alignment", "Better Detail Calibration"]
        return tags[:3] or ["Better Feedback Adaptation"]

    def _global_skill_update_review(self, task_id: str) -> dict[str, Any]:
        feedback = self.repo.all_by("feedback", "task_id", task_id)
        subtasks = self.repo.all_by("subtasks", "task_id", task_id)
        traces = []
        for execution in self.repo.all_by("executions", "task_id", task_id):
            traces.extend(self.repo.all_by("traces", "execution_id", execution["id"]))
        tags: list[str] = []
        for subtask in subtasks:
            tags.extend(subtask.get("enhancement_tags", []))
        return {
            "feedback_count": len(feedback),
            "trace_count": len(traces),
            "skill_change_records": [
                {
                    "subtask_id": item["id"],
                    "skill_id": item.get("selected_skill_id"),
                    "enhancement_tags": item.get("enhancement_tags", []),
                }
                for item in subtasks
                if item.get("enhancement_tags")
            ],
            "top_enhancement_tags": list(dict.fromkeys(tags))[:5],
            "review_result": "MVP 自动审查完成；如存在 bad 反馈，下一版应优先检查对应 cache skill patch。",
        }

    def _create_plan_revision(
        self,
        task_id: str,
        goals: list[str],
        source: str,
        previous_revision_id: str | None,
    ) -> dict[str, Any]:
        existing = self.repo.all_by("plan_revisions", "task_id", task_id)
        revision_number = len(existing) + 1
        plan_text = "\n".join(f"{index}. {goal}" for index, goal in enumerate(goals, start=1))
        revision = PlanRevision(
            id=new_id("planrev"),
            task_id=task_id,
            revision_number=revision_number,
            source=source,
            plan_text=plan_text,
            subtask_goals=goals,
            previous_revision_id=previous_revision_id,
        )
        return self.repo.upsert("plan_revisions", to_dict(revision))

    def _create_subtasks_for_plan(self, task_id: str, plan_revision_id: str, goals: list[str]) -> list[dict[str, Any]]:
        subtasks = []
        for index, goal in enumerate(goals, start=1):
            subtask = Subtask(
                id=new_id("subtask"),
                task_id=task_id,
                index=index,
                goal=goal,
                plan_revision_id=plan_revision_id,
                status="skill_selection" if index == 1 else "pending",
            )
            recommendations = self.skills.recommend(goal, task_id=task_id)
            subtask.candidate_skill_ids = [skill["id"] for skill in recommendations]
            subtasks.append(self.repo.upsert("subtasks", to_dict(subtask)))
        return subtasks

    def _parse_plan_text(self, plan_text: str) -> list[str]:
        goals = []
        for line in plan_text.splitlines():
            cleaned = line.strip()
            cleaned = cleaned.lstrip("-* ")
            cleaned = cleaned.split(". ", 1)[1] if cleaned[:2].replace(".", "").isdigit() and ". " in cleaned else cleaned
            if cleaned:
                goals.append(cleaned)
        return goals

    def _current_subtasks(self, task: dict[str, Any]) -> list[dict[str, Any]]:
        subtask_ids = task.get("subtask_ids", [])
        if subtask_ids:
            items = [self.repo.get("subtasks", subtask_id) for subtask_id in subtask_ids]
            return sorted([item for item in items if item], key=lambda item: item["index"])
        return sorted(self.repo.all_by("subtasks", "task_id", task["id"]), key=lambda item: item["index"])

    def _record_skill_upgrade_event(
        self,
        subtask: dict[str, Any],
        feedback: dict[str, Any],
        skill_update: dict[str, Any],
        reason: str,
    ) -> dict[str, Any] | None:
        if skill_update.get("mode") not in {"skill_optimize", "trace_to_skill"}:
            return None
        event = SkillUpgradeEvent(
            id=new_id("upgrade"),
            task_id=subtask["task_id"],
            subtask_id=subtask["id"],
            feedback_id=feedback["id"],
            skill_id=skill_update.get("new_skill_id") or skill_update.get("skill_id"),
            mode=skill_update["mode"],
            before_summary=skill_update.get("before_summary", ""),
            after_summary=skill_update.get("after_summary", ""),
            enhancement_tags=skill_update.get("enhancement_tags", []),
            reason=skill_update.get("reason") or reason,
            source_feedback={
                "rating": feedback.get("rating"),
                "reasons": feedback.get("reasons", []),
                "checkpoint_status": feedback.get("checkpoint_status"),
                "checkpoint_reasons": feedback.get("checkpoint_reasons", []),
                "comment": feedback.get("comment", ""),
                "refinement_instructions": feedback.get("refinement_instructions", ""),
            },
        )
        return self.repo.upsert("skill_upgrade_events", to_dict(event))

    def _skill_metrics(self, skill_id: str) -> dict[str, Any]:
        executions = [item for item in self.repo.list("executions") if item.get("skill_id") == skill_id]
        completed = [item for item in executions if item.get("status") == "completed"]
        feedback = [item for item in self.repo.list("feedback") if item.get("execution_id") in {execution["id"] for execution in executions}]
        positive = [item for item in feedback if item.get("rating") in {"good", "normal"} and item.get("checkpoint_status", "ready") == "ready"]
        runtimes = []
        for execution in completed:
            runtime = self._runtime_seconds(execution.get("started_at"), execution.get("ended_at"))
            if runtime is not None:
                runtimes.append(runtime)
        return {
            "usage_count": len(executions),
            "success_rate": round((len(positive) / len(feedback)) * 100, 2) if feedback else 0,
            "stability": round((len(completed) / len(executions)) * 100, 2) if executions else 0,
            "avg_runtime": round(sum(runtimes) / len(runtimes), 2) if runtimes else 0,
        }

    def _runtime_seconds(self, started_at: str | None, ended_at: str | None) -> float | None:
        if not started_at or not ended_at:
            return None
        try:
            from datetime import datetime

            start = datetime.fromisoformat(started_at)
            end = datetime.fromisoformat(ended_at)
            return (end - start).total_seconds()
        except ValueError:
            return None

    def _skill_category(self, skill: dict[str, Any], metrics: dict[str, Any], task_id: str | None) -> str:
        if skill.get("status") == "locked":
            return "locked"
        if task_id and skill.get("scope") == "task" and skill.get("task_id") == task_id:
            return "your_skill"
        if skill.get("scope") == "global_seed":
            return "core"
        if metrics.get("usage_count", 0) <= 1:
            return "less_used"
        return "your_skill"

    def _skill_steps(self, skill: dict[str, Any]) -> list[str]:
        if skill.get("origin") == "trace_distilled":
            return ["Replay useful trace pattern", "Apply distilled workflow", "Collect checkpoint feedback"]
        if skill.get("origin") == "generated_for_task":
            return ["Understand subtask goal", "Choose task-specific actions", "Generate traceable output"]
        return ["Read task context", "Apply skill output contract", "Return result and trace"]

    def _skill_workflow(self, skill: dict[str, Any]) -> list[str]:
        return [
            "Skill recommendation",
            skill.get("algorithm_metadata", {}).get("algorithm", "manual_or_seed"),
            "Execution trace",
            "Checkpoint feedback",
            "Skill evolution",
        ]

    def _unity_events(
        self,
        task_id: str,
        current: dict[str, Any] | None,
        execution: dict[str, Any] | None,
        last_trace: dict[str, Any] | None,
    ) -> list[dict[str, Any]]:
        events = []
        if current:
            events.append({"type": "subtask_status", "value": current.get("status"), "subtask_id": current.get("id")})
        if execution:
            events.append({"type": "execution_status", "value": execution.get("status"), "execution_id": execution.get("id")})
        if last_trace:
            events.append({"type": "character_state", "value": last_trace.get("character_state"), "trace_id": last_trace.get("id")})
        if self.repo.all_by("skill_upgrade_events", "task_id", task_id):
            events.append({"type": "skill_upgrade_available", "value": True})
        return events

    def _unity_game_map(
        self,
        task: dict[str, Any],
        subtasks: list[dict[str, Any]],
        current: dict[str, Any] | None,
        last_trace: dict[str, Any] | None,
    ) -> dict[str, Any]:
        nodes = []
        edges = []
        previous_node_id = None
        current_id = current.get("id") if current else None
        for index, subtask in enumerate(subtasks):
            node_id = f"node_{subtask['id']}"
            status = subtask.get("status", "pending")
            node = {
                "id": node_id,
                "subtask_id": subtask["id"],
                "type": "subtask_checkpoint",
                "index": subtask["index"],
                "label": f"Subtask {subtask['index']}",
                "goal": subtask.get("goal", ""),
                "status": status,
                "selected_skill_id": subtask.get("selected_skill_id"),
                "checkpoint_status": subtask.get("checkpoint", {}).get("status", "unknown"),
                "position": {
                    "x": 0.25 if index % 2 == 0 else 0.72,
                    "y": round(index / max(len(subtasks) - 1, 1), 3),
                },
                "visual_state": self._node_visual_state(status, subtask["id"] == current_id),
            }
            nodes.append(node)
            if previous_node_id:
                edges.append(
                    {
                        "from": previous_node_id,
                        "to": node_id,
                        "type": "route",
                        "status": "completed" if status in {"completed", "waiting_feedback"} else "pending",
                    }
                )
            previous_node_id = node_id
        focus_node_id = f"node_{current_id}" if current_id else (nodes[0]["id"] if nodes else None)
        return {
            "schema_version": "unity_game_map.v1",
            "theme": "roadmap",
            "nodes": nodes,
            "edges": edges,
            "agent": {
                "avatar": "blue_agent_car",
                "focus_node_id": focus_node_id,
                "character_state": last_trace.get("character_state") if last_trace else "idle",
                "animation_hint": self._animation_hint(last_trace.get("character_state") if last_trace else "idle"),
            },
            "camera": {
                "mode": "follow_current_node",
                "focus_node_id": focus_node_id,
            },
        }

    def _node_visual_state(self, status: str, is_current: bool) -> str:
        if is_current and status in {"running", "skill_selection", "waiting_feedback"}:
            return "active"
        if status == "completed":
            return "completed"
        if status == "waiting_feedback":
            return "review"
        if status == "superseded":
            return "disabled"
        return "locked"

    def _animation_hint(self, character_state: str) -> str:
        return {
            "idle": "parked",
            "thinking_to_selecting": "thinking",
            "selecting_to_preparing": "select_skill",
            "executing": "drive_route",
            "reviewing_to_done": "checkpoint_complete",
        }.get(character_state, "idle")

    def _require(self, collection: str, item_id: str) -> dict[str, Any]:
        item = self.repo.get(collection, item_id)
        if not item:
            raise KeyError(f"{collection}:{item_id} not found")
        return item


def _requirements_answer(question: str) -> str:
    return (
        "需求理解：\n"
        f"- 原始任务：{question}\n"
        "- 用户想要的是可以直接复制/阅读的答案，不是系统执行日志。\n"
        "- 输出应简单、少选项、好决策；如果涉及日期/营业/天气，MVP 先给稳定地点建议，后续可接实时工具校验。"
    )


def _shanghai_simple_recommendation(question: str) -> str:
    return (
        "5.20 上海简单去哪玩推荐：\n\n"
        "首选：武康路/安福路 citywalk + 咖啡甜品 + 外滩夜景\n"
        "- 适合：想轻松、好拍照、不想排太满。\n"
        "- 简单路线：武康路 -> 安福路/乌鲁木齐中路喝咖啡 -> 傍晚去外滩或北外滩看夜景。\n\n"
        "备选 1：徐汇滨江散步 + 西岸美术馆周边\n"
        "- 适合：更安静、适合聊天散步。\n"
        "- 简单路线：龙美术馆/西岸美术馆周边 -> 徐汇滨江 -> 找一家江边餐厅吃晚饭。\n\n"
        "备选 2：前滩太古里 + 晚餐\n"
        "- 适合：怕天气不好、想省心，有商场、餐厅和拍照点。\n"
        "- 简单路线：前滩太古里逛一圈 -> 选一家餐厅 -> 饭后散步。\n\n"
        "一句话建议：如果是 5.20 约会，选“武康路/安福路 + 外滩夜景”最稳；别安排太多点，留时间聊天会更舒服。"
    )


def _is_shanghai_recommendation(text: str) -> bool:
    lowered = text.lower()
    return ("上海" in lowered or "shanghai" in lowered) and any(
        keyword in lowered for keyword in ["去哪玩", "怎么玩", "推荐", "路线", "攻略", "玩"]
    )


def _is_direct_answer_request(text: str) -> bool:
    lowered = text.lower()
    return any(
        keyword in lowered
        for keyword in ["帮我写", "给我写", "写一个", "推荐", "去哪玩", "怎么玩", "吃什么", "路线", "攻略", "文案"]
    )


def _compose_final_result(subtasks: list[dict[str, Any]]) -> str:
    answers = [item.get("user_answer") or item.get("result") for item in subtasks if item.get("user_answer") or item.get("result")]
    if not answers:
        return ""
    final_answer = next((answer for answer in reversed(answers) if "简单去哪玩推荐" in answer or "首选：" in answer), None)
    return final_answer or answers[-1]
