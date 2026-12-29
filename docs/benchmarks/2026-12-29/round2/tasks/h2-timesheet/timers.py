"""Named timers: "pomodoro 25m", "tea 4m"."""
import re


def _minutes(text: str) -> int:
    """Minutes in a duration like "1h30m", "45m" or "2h"."""
    m = re.fullmatch(r"\s*(?:(\d+)h)?\s*(?:(\d+)m)?\s*", text)
    if not m or not (m.group(1) or m.group(2)):
        raise ValueError(f"not a duration: {text!r}")
    return int(m.group(1) or 0) * 60 + int(m.group(2) or 0)


def parse_timer(spec: str) -> tuple[str, int]:
    name, duration = spec.rsplit(" ", 1)
    return name, _minutes(duration) * 60


def total_seconds(specs: list[str]) -> int:
    return sum(parse_timer(s)[1] for s in specs)
