import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


def run(path, *args):
    return subprocess.run([sys.executable, "-m", "todo.cli", "--file", str(path), *args], capture_output=True, text=True)


class HiddenH3(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.file = Path(self.dir.name) / "tasks.json"

    def tearDown(self):
        self.dir.cleanup()

    def test_tags_and_due_in_list(self):
        run(self.file, "add", "Buy clay", "--tag", "studio", "--tag", "errands", "--due", "2027-01-05")
        run(self.file, "add", "Call mum")
        self.assertEqual(run(self.file, "list").stdout, "1 [ ] Buy clay  #studio #errands  due 2027-01-05\n2 [ ] Call mum\n")

    def test_due_only_and_tag_only(self):
        run(self.file, "add", "A", "--due", "2027-02-01")
        run(self.file, "add", "B", "--tag", "x")
        self.assertEqual(run(self.file, "list").stdout, "1 [ ] A  due 2027-02-01\n2 [ ] B  #x\n")

    def test_filter_by_tag(self):
        run(self.file, "add", "A", "--tag", "studio")
        run(self.file, "add", "B", "--tag", "home")
        run(self.file, "add", "C", "--tag", "studio", "--tag", "home")
        self.assertEqual(run(self.file, "list", "--tag", "studio").stdout, "1 [ ] A  #studio\n3 [ ] C  #studio #home\n")

    def test_overdue(self):
        run(self.file, "add", "late b", "--due", "2027-01-03")
        run(self.file, "add", "not yet", "--due", "2027-01-10")
        run(self.file, "add", "late a", "--due", "2027-01-01")
        run(self.file, "add", "no date")
        run(self.file, "add", "done late", "--due", "2026-12-01")
        run(self.file, "done", "5")
        run(self.file, "add", "same day", "--due", "2027-01-05")
        r = run(self.file, "overdue", "--today", "2027-01-05")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(r.stdout, "3 [ ] late a  due 2027-01-01\n1 [ ] late b  due 2027-01-03\n")

    def test_bad_due(self):
        r = run(self.file, "add", "X", "--due", "5th of Jan")
        self.assertEqual(r.returncode, 2)
        self.assertIn("YYYY-MM-DD", r.stderr)
        self.assertFalse(self.file.exists() and json.loads(self.file.read_text()))

    def test_old_file_loads(self):
        self.file.write_text(json.dumps([{"id": 1, "title": "Old", "done": False}]))
        self.assertEqual(run(self.file, "list").stdout, "1 [ ] Old\n")
        run(self.file, "add", "New", "--tag", "t")
        self.assertEqual(run(self.file, "list").stdout, "1 [ ] Old\n2 [ ] New  #t\n")


if __name__ == "__main__":
    unittest.main()
