#!/usr/bin/env python3
"""Check whether the local machine can run a real WorkArena++ experiment.

This script is intentionally read-only. It does not install packages, launch a
browser, or access the gated WorkArena instances.
"""

from __future__ import annotations

import importlib
import json
import os
import shutil
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]


def module_status(name: str) -> dict:
    try:
        importlib.import_module(name)
        return {"name": name, "available": True, "error": None}
    except Exception as exc:  # noqa: BLE001 - diagnostic script
        return {"name": name, "available": False, "error": f"{type(exc).__name__}: {exc}"}


def env_status(name: str) -> dict:
    return {"name": name, "available": bool(os.environ.get(name))}


def main() -> int:
    modules = [module_status(name) for name in ["browsergym", "browsergym.workarena", "playwright"]]
    env = [
        env_status(name)
        for name in [
            "HUGGING_FACE_HUB_TOKEN",
            "HF_TOKEN",
            "SNOW_INSTANCE_URL",
            "SNOW_INSTANCE_UNAME",
            "SNOW_INSTANCE_PWD",
            "OPENAI_API_KEY",
        ]
    ]
    commands = [{"name": name, "available": shutil.which(name) is not None} for name in ["python3"]]
    ready = (
        all(item["available"] for item in modules)
        and (os.environ.get("HUGGING_FACE_HUB_TOKEN") or os.environ.get("HF_TOKEN"))
        and (
            os.environ.get("SNOW_INSTANCE_URL")
            or os.environ.get("SNOW_INSTANCE_UNAME")
            or os.environ.get("SNOW_INSTANCE_PWD")
        )
    )
    report = {
        "ready_for_real_workarena_run": bool(ready),
        "root": str(ROOT),
        "modules": modules,
        "environment": env,
        "commands": commands,
        "blocking_reason": None
        if ready
        else "Missing WorkArena/BrowserGym dependencies and/or gated WorkArena ServiceNow credentials.",
    }
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0 if ready else 2


if __name__ == "__main__":
    raise SystemExit(main())

