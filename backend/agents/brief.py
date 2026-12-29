from langgraph.graph import END, START, StateGraph
from agents.common import State, load


def collate(state: State) -> State:
    rows = state["rows"]
    devs = [x for x in rows["developments"] if not x.get("archived")]
    opps = [x for x in rows["opportunities"] if not x.get("archived") and x.get("stage") not in ("Won", "Lost")]
    return {"result": {"rows": rows,
        "confirmed": sum(d.get("evidence") == "Confirmed development" for d in devs),
        "leads": sum(d.get("evidence") == "Potential lead" for d in devs),
        "opportunities": len(opps), "snapshots": len(rows["briefs"]),
        "nextActions": sum(bool(o.get("nextAction")) for o in opps),
    }}


builder = StateGraph(State)
builder.add_node("load_database", load)
builder.add_node("collate", collate)
builder.add_edge(START, "load_database")
builder.add_edge("load_database", "collate")
builder.add_edge("collate", END)
graph = builder.compile()
