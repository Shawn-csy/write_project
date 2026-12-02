import importlib.util
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location(
    "demo_approval_refresh", Path(__file__).resolve().parents[1] / "ops/dispatch-demo-approval-refresh.py"
)
refresh = importlib.util.module_from_spec(spec)
spec.loader.exec_module(refresh)


class DemoApprovalRefreshTests(unittest.TestCase):
    def test_empty_queue_does_not_dispatch(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(refresh.subprocess, "run") as run:
            refresh.dispatch(Path(directory), "gh")
            run.assert_not_called()

    def test_acknowledges_only_the_batch_dispatched(self):
        with tempfile.TemporaryDirectory() as directory:
            queue = Path(directory)
            first, second, later = [queue / (value * 32 + ".refresh") for value in "abc"]
            first.touch()
            second.touch()

            def receive(*args, **kwargs):
                later.touch()

            with patch.object(refresh.subprocess, "run", side_effect=receive) as run:
                refresh.dispatch(queue, "gh")
            run.assert_called_once()
            self.assertEqual(list(queue.iterdir()), [later])

    def test_cannot_lose_notification_when_dispatch_fails(self):
        with tempfile.TemporaryDirectory() as directory:
            queue = Path(directory)
            marker = queue / ("a" * 32 + ".refresh")
            marker.touch()
            with patch.object(refresh.subprocess, "run", side_effect=subprocess.CalledProcessError(1, "gh")):
                with self.assertRaises(subprocess.CalledProcessError):
                    refresh.dispatch(queue, "gh")
            self.assertTrue(marker.exists())
