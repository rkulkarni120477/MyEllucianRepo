from langgraph.graph import END, START, StateGraph
from agents.common import State, extract, load


def read_source(state: State) -> State:
    data = state["input"]
    text, url, published = data.get("text", ""), data.get("url", ""), data.get("published", "")
    if not isinstance(text, str) or not 80 <= len(text) <= 60000:
        raise ValueError("Source text must contain 80 to 60000 characters.")
    if not isinstance(url, str) or not url.startswith("https://"):
        raise ValueError("A source link starting with https:// is required.")
    if not isinstance(published, str):
        raise ValueError("Publication date must be text.")
    return {"result": extract(text, url, published)}


def review_queue(state: State) -> State:
    rows = state["rows"]
    return {"result": {"rows": rows, "pending": sum(p.get("status") == "pending" for p in rows["proposals"])}}


builder = StateGraph(State)
builder.add_node("load_database", load)
builder.add_node("review_queue", review_queue)
builder.add_node("extract", read_source)
builder.add_conditional_edges(START, lambda state: "view" if state["input"].get("mode") == "view" else "extract",
                              {"view": "load_database", "extract": "extract"})
builder.add_edge("load_database", "review_queue")
builder.add_edge("review_queue", END)
builder.add_edge("extract", END)
graph = builder.compile()
