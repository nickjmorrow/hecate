"""How a task is shown in a list."""
from .store import Task


def line(task: Task) -> str:
    box = "[x]" if task.done else "[ ]"
    return f"{task.id} {box} {task.title}"
