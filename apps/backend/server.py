from __future__ import annotations

import json
import mimetypes
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

ROOT = Path(__file__).resolve().parents[2]
BACKEND_DIR = Path(__file__).resolve().parent
FRONTEND_DIR = ROOT / "apps" / "frontend"
DATA_DIR = BACKEND_DIR / "data"
SKILLS_DIR = ROOT / "skills"
CACHE_DIR = ROOT / "cache"

sys.path.insert(0, str(BACKEND_DIR))

from openclaw.engine import OpenClawEngine
from openclaw.repository import JsonRepository
from openclaw.skills import SkillLibrary

repo = JsonRepository(DATA_DIR)
skill_library = SkillLibrary(repo, SKILLS_DIR, CACHE_DIR)
skill_library.sync_from_disk()
engine = OpenClawEngine(repo, skill_library, CACHE_DIR)


class OpenClawHandler(BaseHTTPRequestHandler):
    server_version = "OpenClawMVP/0.1"

    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path
        try:
            if path == "/api/skills":
                return self._json({"skills": skill_library.all_skills()})
            if path == "/api/skill-library":
                query = parse_qs(parsed.query)
                task_id = (query.get("task_id") or [None])[0]
                return self._json(engine.skill_library_view(task_id))
            if path.startswith("/api/tasks/") and path.count("/") == 3:
                task_id = path.split("/")[-1]
                return self._json(engine.task_detail(task_id))
            if path.startswith("/api/subtasks/") and path.endswith("/recommendations"):
                subtask_id = path.split("/")[3]
                return self._json({"recommendations": engine.recommend_for_subtask(subtask_id)})
            if path.startswith("/api/executions/") and path.endswith("/stream"):
                execution_id = path.split("/")[3]
                return self._sse(execution_id)
            if path.startswith("/api/unity/state/"):
                task_id = path.split("/")[-1]
                return self._json(engine.unity_state(task_id))
            if path == "/api/unity/manifest":
                return self._json(
                    {
                        "schema_version": "unity_manifest.v1",
                        "state_endpoint": "/api/unity/state/{task_id}",
                        "event_types": [
                            "subtask_status",
                            "execution_status",
                            "character_state",
                            "skill_upgrade_available",
                        ],
                        "game_map_schema": "unity_game_map.v1",
                        "game_map": {
                            "theme": "roadmap",
                            "node_types": ["subtask_checkpoint"],
                            "edge_types": ["route"],
                            "visual_states": ["active", "completed", "review", "locked", "disabled"],
                            "agent_avatar": "blue_agent_car",
                        },
                        "character_states": [
                            "idle",
                            "thinking_to_selecting",
                            "selecting_to_preparing",
                            "executing",
                            "reviewing_to_done",
                        ],
                    }
                )
            return self._static(path)
        except Exception as exc:
            return self._error(exc)

    def do_POST(self):
        parsed = urlparse(self.path)
        path = parsed.path
        try:
            body = self._read_json()
            if path == "/api/tasks":
                return self._json(engine.create_task(str(body.get("question", ""))), status=201)
            if path.startswith("/api/tasks/") and path.endswith("/plan"):
                task_id = path.split("/")[3]
                return self._json(engine.edit_execution_plan(task_id, str(body.get("plan_text", ""))))
            if path.startswith("/api/subtasks/") and path.endswith("/select-skill"):
                subtask_id = path.split("/")[3]
                return self._json({"subtask": engine.select_skill(subtask_id, body.get("skill_id"))})
            if path.startswith("/api/subtasks/") and path.endswith("/skill-usage"):
                subtask_id = path.split("/")[3]
                return self._json(
                    {
                        "subtask": engine.update_skill_usage(
                            subtask_id,
                            str(body.get("skill_id", "")),
                            bool(body.get("must_use_first", True)),
                            str(body.get("instructions", "")),
                        )
                    }
                )
            if path.startswith("/api/subtasks/") and path.endswith("/execute"):
                subtask_id = path.split("/")[3]
                return self._json({"execution": engine.start_execution(subtask_id, body.get("skill_id"))}, status=201)
            if path.startswith("/api/subtasks/") and path.endswith("/feedback"):
                subtask_id = path.split("/")[3]
                return self._json(
                    engine.submit_feedback(
                        subtask_id,
                        str(body.get("rating", "normal")),
                        body.get("reasons") or [],
                        str(body.get("comment", "")),
                        str(body.get("source", "user")),
                        bool(body.get("is_explicit", True)),
                        str(body.get("checkpoint_status", "ready")),
                        body.get("checkpoint_reasons") or [],
                        str(body.get("refinement_instructions", "")),
                    )
                )
            if path.startswith("/api/tasks/") and path.endswith("/final-evaluation"):
                task_id = path.split("/")[3]
                return self._json(engine.submit_final_evaluation(task_id, body))
            return self._json({"error": "not_found"}, status=404)
        except Exception as exc:
            return self._error(exc)

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()

    def _read_json(self) -> dict:
        length = int(self.headers.get("content-length") or 0)
        if not length:
            return {}
        raw = self.rfile.read(length).decode("utf-8")
        return json.loads(raw or "{}")

    def _json(self, payload: dict, status: int = 200):
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()
        self.wfile.write(raw)

    def _sse(self, execution_id: str):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        for item in engine.stream_execution_events(execution_id):
            raw = f"event: {item['event']}\ndata: {json.dumps(item['data'], ensure_ascii=False)}\n\n"
            self.wfile.write(raw.encode("utf-8"))
            self.wfile.flush()

    def _static(self, path: str):
        if path == "/":
            target = FRONTEND_DIR / "index.html"
        else:
            target = (FRONTEND_DIR / path.lstrip("/")).resolve()
            if not str(target).startswith(str(FRONTEND_DIR.resolve())):
                return self._json({"error": "invalid_path"}, status=400)
        if not target.exists() or not target.is_file():
            return self._json({"error": "not_found"}, status=404)
        content = target.read_bytes()
        mime = mimetypes.guess_type(str(target))[0] or "application/octet-stream"
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(content)))
        self.end_headers()
        self.wfile.write(content)

    def _error(self, exc: Exception):
        status = 404 if isinstance(exc, KeyError) else 400
        return self._json({"error": type(exc).__name__, "message": str(exc)}, status=status)

    def log_message(self, format, *args):
        sys.stderr.write("%s - %s\n" % (self.address_string(), format % args))


def main():
    host = "127.0.0.1"
    port = 8787
    server = ThreadingHTTPServer((host, port), OpenClawHandler)
    print(f"OpenClaw MVP running at http://{host}:{port}")
    server.serve_forever()


if __name__ == "__main__":
    main()
