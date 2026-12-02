"""Signal the production host after a Demo moderation approval is committed."""

import logging
import os
from pathlib import Path
from uuid import uuid4

import httpx

logger = logging.getLogger(__name__)


def request_demo_approval_refresh() -> None:
    directory = os.getenv("WP_DEMO_APPROVAL_QUEUE_DIR")
    if not directory:
        return
    try:
        queue = Path(directory)
        queue.mkdir(parents=True, exist_ok=True)
        # One immutable marker per approval lets the consumer acknowledge a
        # dispatched batch without dropping approvals that arrive mid-dispatch.
        marker = f"{uuid4().hex}.refresh"
        (queue / marker).touch(exist_ok=False)
    except OSError:
        # The review is already committed; an unavailable queue must not turn
        # the successful operation into a failed moderation response.
        logger.exception("Could not enqueue Pages refresh after Demo approval")
        return

    wake_url = os.getenv("WP_DEMO_APPROVAL_WAKE_URL")
    if wake_url:
        try:
            httpx.post(f"{wake_url}/{marker}", timeout=1, trust_env=False).raise_for_status()
        except httpx.HTTPError:
            logger.warning("Could not wake Pages refresh dispatcher; approval notification remains queued")
