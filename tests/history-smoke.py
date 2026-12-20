from pathlib import Path
import sys
import threading
from urllib.request import urlopen

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import (
    FINAL_ANSWER_MARKER,
    ThreadingHTTPServer,
    UIHandler,
    normalize_history,
    render_final,
    render_process,
)


history = [
    {"role": "user", "content": [{"text": "计算2+4", "type": "text"}]},
    {"role": "assistant", "content": [{"text": "6"}]},
    {"role": "user", "content": "刚才我让你算了什么"},
]

assert normalize_history(history) == [
    {"role": "user", "content": "计算2+4"},
    {"role": "assistant", "content": "6"},
    {"role": "user", "content": "刚才我让你算了什么"},
]

wrapped_history = [{
    "role": "assistant",
    "content": (
        "<details><summary>查看工具执行过程</summary>工具日志</details>\n\n"
        f"{FINAL_ANSWER_MARKER}\n\n### 最终结果\n\n这是最终回答。"
    ),
}]
assert normalize_history(wrapped_history) == [
    {"role": "assistant", "content": "这是最终回答。"},
]

tool_runs = {
    1: {
        "index": 1,
        "tool": "browser_navigate",
        "label": "打开网页",
        "input": {"url": "https://example.com"},
        "status": "success",
        "summary": "页面已打开。",
        "preview": "Page Title: Example\nPage URL: https://example.com",
    },
}
rendered_process = render_process(tool_runs, [1], "正在分析工具结果…")
assert "`browser_navigate`" in rendered_process
assert "https://example.com" in rendered_process
assert "Page Title: Example" in rendered_process
assert "✅ 成功" in rendered_process
assert FINAL_ANSWER_MARKER in render_final(tool_runs, [1], "完成。")

server = ThreadingHTTPServer(("127.0.0.1", 0), UIHandler)
thread = threading.Thread(target=server.serve_forever)
thread.daemon = True
thread.start()
try:
    base_url = "http://127.0.0.1:{}".format(server.server_port)
    with urlopen(base_url + "/", timeout=2) as response:
        page = response.read().decode("utf-8")
    assert "<title>agentbox</title>" in page
    assert "fetch('/api/chat'" in page
    with urlopen(base_url + "/health", timeout=2) as response:
        assert response.read() == b'{"ok":true}'
finally:
    server.shutdown()
    server.server_close()
    thread.join(2)

print("HTML 前端历史上下文转换测试通过。")
