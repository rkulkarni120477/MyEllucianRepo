import json
import sys

from agents import brief, dashboard, intake, tracker, weekly
from agents.common import load, sources


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
    if len(sys.argv) != 3:
        raise ValueError("Expected database path and agent name.")
    db, name = sys.argv[1:]
    data = json.load(sys.stdin)
    if not isinstance(data, dict):
        raise ValueError("Expected a JSON object.")
    state = {"db": db, "input": data}
    graphs = {"dashboard": dashboard.graph, "tracker": tracker.graph,
              "weekly": weekly.graph, "brief": brief.graph, "intake": intake.graph}
    if name == "sources":
        state.update(load(state))
        result = {"sources": sources(state)}
    elif name in graphs:
        result = graphs[name].invoke(state)["result"]
    else:
        raise ValueError("Unknown agent.")
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"{type(exc).__name__}: {exc}", file=sys.stderr)
        sys.exit(1)
