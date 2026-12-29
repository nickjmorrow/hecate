import unittest

from estimates import estimate_minutes
from timers import parse_timer, total_seconds
from timesheet import parse_line, week_minutes


class TimesheetTests(unittest.TestCase):
    def test_line(self):
        self.assertEqual(parse_line("Mon 1h30m design review"), ("Mon", 90, "design review"))

    def test_week(self):
        self.assertEqual(week_minutes(["Mon 2h x", "", "Tue 45m y"]), 165)

    def test_bad_duration(self):
        with self.assertRaises(ValueError):
            parse_line("Wed soon z")


class TimerTests(unittest.TestCase):
    def test_timer(self):
        self.assertEqual(parse_timer("pomodoro 25m"), ("pomodoro", 1500))
        self.assertEqual(total_seconds(["tea 4m", "nap 1h"]), 3840)


class EstimateTests(unittest.TestCase):
    def test_estimates(self):
        self.assertEqual(estimate_minutes("Plan\nest: 2h\nnotes\nEST: 30m"), 150)


if __name__ == "__main__":
    unittest.main()
