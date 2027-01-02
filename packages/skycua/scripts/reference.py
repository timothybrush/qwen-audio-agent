"""Run real SkyCUA run_episode with deterministic observations and policy outputs."""
import io
import json
from pathlib import Path
import sys
from types import SimpleNamespace

from PIL import Image

root = Path(sys.argv[1]).resolve()
sys.path[:0] = [str(root), str(root / "src")]
# No VM, games, training framework or model is needed for the loop oracle.
sys.modules["tools.dynamic.environments"] = SimpleNamespace(
    DEFAULTS={}, DOMAINS={"osworld": "desktop"}, environment=None, episode=None, load_tasks=None
)
from tools.evaluate_dynamic import run_episode
from skycua.serving.types import ActResult, ActionPlan, AtomicAction, RouteInfo
from skycua.serving.wire import encode_request


def run(frames, clicks, routes):
    turns = []
    def observe():
        buf = io.BytesIO()
        Image.new("RGB", (640, 400), (ord(frames[len(turns)]), 50, 60)).save(buf, "PNG")
        return buf.getvalue()

    def act(req):
        i = len(turns)
        if i == len(clicks):
            result = ActResult("ok", ActionPlan(terminal="finished"), RouteInfo())
        else:
            x = {"a": .2, "A": .22, "b": .8}[clicks[i]]
            route = "native" if routes[i] == "n" else "fast"
            attempted = ("fast", "native") if routes[i] != "f" else ("fast",)
            plan = ActionPlan((AtomicAction("click", point=(x, .3)),))
            result = ActResult("ok", plan, RouteInfo(attempted, route))
        body, _ = encode_request(req, False)
        turns.append({"request": body, "result": result.to_dict()})
        return result

    run_episode("osworld", dict(id="sim", instruction="Test"), (observe, lambda _: False, lambda: 1),
                SimpleNamespace(act=act), 20)
    return turns


print(json.dumps([run(*x) for x in [
    ("AAAA", "aba", "fff"), ("ABC", "aA", "ff"), ("ABCDE", "abab", "ffff"),
    ("AAA", "ab", "fn"), ("ABC", "ab", "ff"), ("ABCD", "abb", "fxf"),
    ("ABCDEFGHIJK", "ababababab", "ffffffffff"),
]]))
