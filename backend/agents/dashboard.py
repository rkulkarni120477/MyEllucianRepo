from langgraph.graph import END, START, StateGraph
from agents.common import State, load


def summarize(state: State) -> State:
    rows = state["rows"]
    devs = [x for x in rows["developments"] if not x.get("archived")]
    opps = [x for x in rows["opportunities"] if not x.get("archived") and x.get("stage") not in ("Won", "Lost")]
    return {"result": {"rows": rows, "lastResearch": state.get("last_run"), "developments": len(devs), "openOpportunities": len(opps),
                       "pendingReview": sum(x.get("status") == "pending" for x in rows["proposals"])}}


builder = StateGraph(State)
builder.add_node("load_database", load)
builder.add_node("summarize", summarize)
builder.add_edge(START, "load_database")
builder.add_edge("load_database", "summarize")
builder.add_edge("summarize", END)
graph = builder.compile()
