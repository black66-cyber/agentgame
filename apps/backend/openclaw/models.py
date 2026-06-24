from __future__ import annotations

from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from typing import Any
from uuid import uuid4


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def new_id(prefix: str) -> str:
    return f"{prefix}_{uuid4().hex[:12]}"


@dataclass
class Task:
    id: str
    question: str
    status: str = "planning"
    subtask_ids: list[str] = field(default_factory=list)
    current_subtask_index: int = 0
    current_plan_revision_id: str | None = None
    final_evaluation_id: str | None = None
    final_result: str | None = None
    global_review: dict[str, Any] = field(default_factory=dict)
    created_at: str = field(default_factory=now_iso)
    updated_at: str = field(default_factory=now_iso)


@dataclass
class Subtask:
    id: str
    task_id: str
    index: int
    goal: str
    plan_revision_id: str | None = None
    status: str = "pending"
    candidate_skill_ids: list[str] = field(default_factory=list)
    selected_skill_id: str | None = None
    skill_usage_policy: dict[str, Any] = field(default_factory=dict)
    execution_id: str | None = None
    result: str | None = None
    user_answer: str | None = None
    summary: dict[str, Any] = field(default_factory=dict)
    checkpoint: dict[str, Any] = field(default_factory=dict)
    enhancement_tags: list[str] = field(default_factory=list)
    created_at: str = field(default_factory=now_iso)
    updated_at: str = field(default_factory=now_iso)


@dataclass
class Skill:
    id: str
    name: str
    description: str
    tags: list[str]
    version: int = 1
    scope: str = "global_seed"
    task_id: str | None = None
    subtask_id: str | None = None
    parent_skill_id: str | None = None
    origin: str = "seed"
    status: str = "active"
    quality_score: float = 0.0
    usage_count: int = 0
    source_path: str | None = None
    content: str = ""
    algorithm_metadata: dict[str, Any] = field(default_factory=dict)
    created_at: str = field(default_factory=now_iso)
    updated_at: str = field(default_factory=now_iso)


@dataclass
class SkillSnapshot:
    id: str
    task_id: str
    skill_id: str
    skill_version: int
    content: str
    cache_path: str
    snapshot_type: str = "task_start"
    source_skill_id: str | None = None
    subtask_id: str | None = None
    recommendation_score: float | None = None
    created_at: str = field(default_factory=now_iso)


@dataclass
class Execution:
    id: str
    task_id: str
    subtask_id: str
    skill_id: str
    status: str = "running"
    actor: str = "openclaw-agent"
    trace_ids: list[str] = field(default_factory=list)
    started_at: str = field(default_factory=now_iso)
    ended_at: str | None = None
    result: str | None = None
    error: str | None = None
    repair_log: list[str] = field(default_factory=list)


@dataclass
class Trace:
    id: str
    execution_id: str
    step_index: int
    thinking_summary: str
    action: str
    character_state: str
    event_type: str = "thinking_action"
    payload: dict[str, Any] = field(default_factory=dict)
    created_at: str = field(default_factory=now_iso)


@dataclass
class Feedback:
    id: str
    task_id: str
    subtask_id: str
    execution_id: str | None
    rating: str
    reasons: list[str] = field(default_factory=list)
    comment: str = ""
    source: str = "user"
    is_explicit: bool = True
    checkpoint_status: str = "ready"
    checkpoint_reasons: list[str] = field(default_factory=list)
    refinement_instructions: str = ""
    classification: str = ""
    evolution_direction: str = ""
    created_at: str = field(default_factory=now_iso)


@dataclass
class FinalEvaluation:
    id: str
    task_id: str
    useful: str
    goal_match: str
    improve_next_time: str = ""
    most_helpful: str = ""
    unnecessary_or_wrong: str = ""
    created_at: str = field(default_factory=now_iso)


@dataclass
class PlanRevision:
    id: str
    task_id: str
    revision_number: int
    source: str
    plan_text: str
    subtask_goals: list[str]
    previous_revision_id: str | None = None
    created_at: str = field(default_factory=now_iso)


@dataclass
class SkillUpgradeEvent:
    id: str
    task_id: str
    subtask_id: str
    feedback_id: str
    skill_id: str
    mode: str
    before_summary: str
    after_summary: str
    enhancement_tags: list[str]
    reason: str
    source_feedback: dict[str, Any]
    created_at: str = field(default_factory=now_iso)


def to_dict(value: Any) -> dict[str, Any]:
    if hasattr(value, "__dataclass_fields__"):
        return asdict(value)
    return dict(value)
