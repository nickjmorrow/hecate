import pathlib
import unittest

from durations import parse_duration


class HiddenH2(unittest.TestCase):
    def test_parse(self):
        self.assertEqual(parse_duration("1h30m"), 90)
        self.assertEqual(parse_duration("45m"), 45)
        self.assertEqual(parse_duration("2h"), 120)
        self.assertEqual(parse_duration(" 1h 5m "), 65)

    def test_bad(self):
        for bad in ["", "soon", "5", "h", "1x"]:
            with self.assertRaises(ValueError, msg=bad):
                parse_duration(bad)

    def test_one_copy(self):
        for name in ["timesheet.py", "timers.py", "estimates.py"]:
            text = pathlib.Path(name).read_text()
            self.assertNotIn("def _minutes", text, name)
            self.assertNotIn("re.fullmatch", text, name)
            self.assertIn("parse_duration", text, name)


if __name__ == "__main__":
    unittest.main()
