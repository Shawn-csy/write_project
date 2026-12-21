"""Schedule cache refresh after a committed management write."""

import os

import httpx
from fastapi import BackgroundTasks

_REVALIDATE_URL = os.getenv("NEXTJS_REVALIDATE_URL", "")
_REVALIDATE_SECRET = os.getenv("REVALIDATE_SECRET", "")


def _send_public_paths_revalidation(paths: list[str]) -> None:
    if not _REVALIDATE_URL or not _REVALIDATE_SECRET or not paths:
        return
    try:
        httpx.post(_REVALIDATE_URL, json={"secret": _REVALIDATE_SECRET, "paths": sorted(set(paths))}, timeout=5)
    except Exception:
        pass


def _queue_demo_revalidation(background_tasks: BackgroundTasks | None, *paths: str) -> None:
    if background_tasks:
        background_tasks.add_task(_send_public_paths_revalidation, list(paths))
