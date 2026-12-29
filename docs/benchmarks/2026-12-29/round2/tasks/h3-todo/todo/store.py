"""Tasks kept in a JSON file (sample data)."""
import json
from dataclasses import asdict, dataclass
from pathlib import Path


@dataclass
class Task:
    id: int
    title: str
    done: bool = False


def load(path: Path) -> list[Task]:
    if not path.exists():
        return []
    return [Task(**row) for row in json.loads(path.read_text())]


def save(path: Path, tasks: list[Task]) -> None:
    path.write_text(json.dumps([asdict(t) for t in tasks], indent=2))


def add(path: Path, title: str) -> Task:
    tasks = load(path)
    task = Task(id=max((t.id for t in tasks), default=0) + 1, title=title)
    tasks.append(task)
    save(path, tasks)
    return task


def mark_done(path: Path, task_id: int) -> Task:
    tasks = load(path)
    for t in tasks:
        if t.id == task_id:
            t.done = True
            save(path, tasks)
            return t
    raise KeyError(task_id)
