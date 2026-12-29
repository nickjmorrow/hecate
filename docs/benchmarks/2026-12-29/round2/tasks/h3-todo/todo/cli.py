"""The command line: python3 -m todo.cli --file tasks.json add|list|done ..."""
import argparse
import sys
from pathlib import Path

from . import store
from .format import line


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="todo")
    parser.add_argument("--file", type=Path, default=Path("tasks.json"))
    sub = parser.add_subparsers(dest="command", required=True)
    p_add = sub.add_parser("add")
    p_add.add_argument("title")
    sub.add_parser("list")
    p_done = sub.add_parser("done")
    p_done.add_argument("id", type=int)
    args = parser.parse_args(argv)

    if args.command == "add":
        task = store.add(args.file, args.title)
        print(f"added {task.id}")
    elif args.command == "list":
        for task in store.load(args.file):
            print(line(task))
    elif args.command == "done":
        try:
            store.mark_done(args.file, args.id)
        except KeyError:
            print(f"no task {args.id}", file=sys.stderr)
            return 1
        print(f"done {args.id}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
