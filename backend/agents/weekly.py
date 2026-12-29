from datetime import date, datetime, timedelta
from langgraph.graph import END, START, StateGraph
from agents.common import State, load


def review(state: State) -> State:
    today = date.today()
    monday = today - timedelta(days=today.weekday())
    weeks = []
    for offset in range(-3, 2):
        start = monday + timedelta(weeks=offset)
        end = start + timedelta(days=6)
        def created_in_week(record):
            stamp = record.get("createdAt")
            if not stamp or record.get("archived"):
                return False
            try:
                day = datetime.fromisoformat(stamp.replace("Z", "+00:00")).astimezone().date()
            except (TypeError, ValueError):
                return False
            return start <= day <= end
        created = sum(created_in_week(d) for d in state["rows"]["developments"])
        weeks.append({"start": start.isoformat(), "end": end.isoformat(), "created": created})
    return {"result": {"rows": state["rows"], "weeks": weeks}}


builder = StateGraph(State)
builder.add_node("load_database", load)
builder.add_node("review_weeks", review)
builder.add_edge(START, "load_database")
builder.add_edge("load_database", "review_weeks")
builder.add_edge("review_weeks", END)
graph = builder.compile()
