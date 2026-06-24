from __future__ import annotations

import json
import threading
from pathlib import Path
from typing import Any


class JsonRepository:
    """Small JSON-file repository used until the MVP moves to a database."""

    collections = {
        "tasks",
        "subtasks",
        "skills",
        "skill_snapshots",
        "executions",
        "traces",
        "feedback",
        "final_evaluations",
        "plan_revisions",
        "skill_upgrade_events",
    }

    def __init__(self, data_dir: Path):
        self.data_dir = data_dir
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        for name in self.collections:
            path = self._path(name)
            if not path.exists():
                path.write_text("[]", encoding="utf-8")

    def _path(self, collection: str) -> Path:
        if collection not in self.collections:
            raise KeyError(f"Unknown collection: {collection}")
        return self.data_dir / f"{collection}.json"

    def list(self, collection: str) -> list[dict[str, Any]]:
        with self._lock:
            return json.loads(self._path(collection).read_text(encoding="utf-8"))

    def all_by(self, collection: str, field: str, value: Any) -> list[dict[str, Any]]:
        return [item for item in self.list(collection) if item.get(field) == value]

    def get(self, collection: str, item_id: str) -> dict[str, Any] | None:
        for item in self.list(collection):
            if item.get("id") == item_id:
                return item
        return None

    def upsert(self, collection: str, item: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            items = self.list(collection)
            for index, current in enumerate(items):
                if current.get("id") == item.get("id"):
                    items[index] = item
                    self._write(collection, items)
                    return item
            items.append(item)
            self._write(collection, items)
            return item

    def update(self, collection: str, item_id: str, patch: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            items = self.list(collection)
            for index, item in enumerate(items):
                if item.get("id") == item_id:
                    next_item = {**item, **patch}
                    items[index] = next_item
                    self._write(collection, items)
                    return next_item
        raise KeyError(f"{collection}:{item_id} not found")

    def _write(self, collection: str, items: list[dict[str, Any]]) -> None:
        self._path(collection).write_text(
            json.dumps(items, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
