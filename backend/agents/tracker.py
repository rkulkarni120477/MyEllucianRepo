import http.client
import ipaddress
import socket
import ssl
import urllib.robotparser
from html.parser import HTMLParser
from urllib.parse import urlsplit

from langgraph.graph import END, START, StateGraph
from agents.common import State, extract, load, sources


class TextParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.hidden = 0
        self.parts = []

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style", "svg", "noscript"):
            self.hidden += 1

    def handle_endtag(self, tag):
        if tag in ("script", "style", "svg", "noscript") and self.hidden:
            self.hidden -= 1

    def handle_data(self, data):
        if not self.hidden:
            self.parts.append(data)


class PublicHTTPSConnection(http.client.HTTPSConnection):
    def connect(self):
        addresses = socket.getaddrinfo(self.host, 443, type=socket.SOCK_STREAM)
        if not addresses or any(not ipaddress.ip_address(a[4][0]).is_global for a in addresses):
            raise ValueError("Source resolves to a non-public address.")
        address = addresses[0][4][0]
        sock = socket.create_connection((address, 443), self.timeout)
        try:
            self.sock = ssl.create_default_context().wrap_socket(sock, server_hostname=self.host)
        except Exception:
            sock.close()
            raise


def read_public(host: str, path: str, limit: int, agent: str):
    conn = PublicHTTPSConnection(host, timeout=30)
    try:
        conn.request("GET", path, headers={"User-Agent": agent, "Accept": "text/html,text/plain"})
        response = conn.getresponse()
        if 300 <= response.status < 400:
            raise ValueError(f"Source redirected (HTTP {response.status}); review it manually.")
        data = response.read(limit + 1)
        if len(data) > limit:
            raise ValueError("Source response is too large.")
        return response.status, response.headers, data
    finally:
        conn.close()


def fetch(state: State) -> State:
    url = state["input"].get("url")
    if not isinstance(url, str) or url not in sources(state):
        raise ValueError("Choose a source already linked in the tracker or starting dataset.")
    agent = "EllucianRadarLocal/1.0"
    origin = urlsplit(url)
    status, _, robots_text = read_public(origin.hostname, "/robots.txt", 500000, agent)
    if status not in (200, 404):
        raise ValueError(f"Could not read source robots.txt (HTTP {status}).")
    robots = urllib.robotparser.RobotFileParser()
    robots.parse(robots_text.decode("utf-8", errors="replace").splitlines())
    if not robots.can_fetch(agent, url):
        raise ValueError("The source's robots.txt does not permit automated access.")
    status, headers, raw = read_public(origin.hostname, origin.path or "/", 2000000, agent)
    if status != 200:
        raise ValueError(f"Source returned HTTP {status}.")
    if headers.get_content_type() != "text/html":
        raise ValueError("The source did not return an HTML page.")
    text = raw.decode(headers.get_content_charset() or "utf-8", errors="replace")
    parser = TextParser()
    parser.feed(text)
    content = " ".join(" ".join(parser.parts).split())[:24000]
    if len(content) < 80:
        raise ValueError("The source did not contain enough readable text.")
    return {"text": content, "url": url}


def analyze(state: State) -> State:
    return {"result": {"url": state["url"], "text": state["text"],
                       **extract(state["text"], state["url"], "")}}


def tracker_view(state: State) -> State:
    rows = state["rows"]
    return {"result": {"rows": rows, "developments": sum(not d.get("archived") for d in rows["developments"])}}


builder = StateGraph(State)
builder.add_node("load_database", load)
builder.add_node("tracker_view", tracker_view)
builder.add_node("fetch_official_source", fetch)
builder.add_node("extract", analyze)
builder.add_edge(START, "load_database")
builder.add_conditional_edges("load_database", lambda state: "view" if state["input"].get("mode") == "view" else "research",
                              {"view": "tracker_view", "research": "fetch_official_source"})
builder.add_edge("tracker_view", END)
builder.add_edge("fetch_official_source", "extract")
builder.add_edge("extract", END)
graph = builder.compile()
