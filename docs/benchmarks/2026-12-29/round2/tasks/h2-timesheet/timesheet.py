"""A week's timesheet: lines like "Mon 1h30m design review" (sample data)."""
import re


def _minutes(text: str) -> int:
    """Minutes in a duration like "1h30m", "45m" or "2h"."""
    m = re.fullmatch(r"\s*(?:(\d+)h)?\s*(?:(\d+)m)?\s*", text)
    if not m or not (m.group(1) or m.group(2)):
        raise ValueError(f"not a duration: {text!r}")
    return int(m.group(1) or 0) * 60 + int(m.group(2) or 0)


def parse_line(line: str) -> tuple[str, int, str]:
    day, duration, note = line.split(" ", 2)
    return day, _minutes(duration), note


def week_minutes(lines: list[str]) -> int:
    return sum(parse_line(l)[1] for l in lines if l.strip())
