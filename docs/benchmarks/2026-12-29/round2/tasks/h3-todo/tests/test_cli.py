import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


def run(path: Path, *args: str) -> subprocess.CompletedProcess:
    return subprocess.run([sys.executable, "-m", "todo.cli", "--file", str(path), *args], capture_output=True, text=True)


class CliTests(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.file = Path(self.dir.name) / "tasks.json"

    def tearDown(self):
        self.dir.cleanup()

    def test_add_list_done(self):
        self.assertEqual(run(self.file, "add", "Buy clay").stdout, "added 1\n")
        run(self.file, "add", "Glaze mugs")
        self.assertEqual(run(self.file, "done", "1").stdout, "done 1\n")
        self.assertEqual(run(self.file, "list").stdout, "1 [x] Buy clay\n2 [ ] Glaze mugs\n")

    def test_done_unknown(self):
        r = run(self.file, "done", "9")
        self.assertEqual(r.returncode, 1)
        self.assertIn("no task 9", r.stderr)
