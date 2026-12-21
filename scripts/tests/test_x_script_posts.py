import json
import runpy
import tempfile
import unittest
from pathlib import Path


collector = runpy.run_path(str(Path(__file__).parents[1] / "ops" / "collect-x-script-posts.py"))
save_batch = collector["save_batch"]


class XScriptBatchTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.output = Path(temp.name)
        self.searches = [{"query": q, "status": "empty", "posts": []} for q in collector["QUERIES"]]
        self.batch = {"searches": self.searches}
        self.post = {"url": "https://x.com/test/status/123?q=1", "text": "台本",
                     "createdAt": "2026-12-21T01:00:00Z", "links": ["https://example.com/a"]}

    def test_duplicate_keeps_longer_text_links_and_source_queries(self):
        self.searches[0].update(status="ok", posts=[self.post])
        self.searches[1].update(status="ok", posts=[dict(self.post, text="台本全文", links=["https://example.com/b"])])
        self.searches[2].update(status="error", error="search unavailable")
        summary = save_batch(self.batch, self.output)
        folder = Path(summary["output"])
        self.assertEqual(summary["posts"], 1)
        self.assertEqual(json.loads((folder / "manifest.json").read_text()), summary)
        self.assertIn("search unavailable", (folder / "posts.txt").read_text())
        post = json.loads((folder / "posts.jsonl").read_text())
        self.assertEqual(post["queries"], collector["QUERIES"][:2])
        self.assertEqual(post["text"], "台本全文")
        self.assertEqual(post["url"], "https://x.com/test/status/123")
        self.assertEqual(post["links"], ["https://example.com/a", "https://example.com/b"])
        self.assertNotEqual(save_batch(self.batch, self.output)["output"], summary["output"])

    def test_invalid_batches_leave_no_partial_files(self):
        for records in ([], [dict(self.post, url="https://example.org/user/status/123")],
                        [dict(self.post, text="   ")], [self.post] * 26):
            self.searches[0].update(status="ok", posts=records)
            with self.assertRaises(ValueError):
                save_batch(self.batch, self.output)
        with self.assertRaises(ValueError):
            save_batch({"searches": self.searches[1:]}, self.output)
        self.assertFalse(list(self.output.iterdir()))
