import atexit
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
from pathlib import Path
from socketserver import ThreadingMixIn
import shutil
import subprocess
import threading
import time
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen
import webbrowser

ROOT = Path(__file__).resolve().parent


def load_env_file(path):
    if not path.exists():
        return
    with path.open("r", encoding="utf-8-sig") as env_file:
        for raw_line in env_file:
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            key = key.strip()
            value = value.strip()
            if not key or not key.replace("_", "a").isalnum() or key[0].isdigit():
                continue
            if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
                value = value[1:-1]
            else:
                value = value.split(" #", 1)[0].rstrip()
            os.environ.setdefault(key, value)


load_env_file(ROOT / ".env")


AGENT_HOST = "127.0.0.1"
AGENT_PORT = int(os.getenv("AGENT_SERVER_PORT", "8765"))
AGENT_URL = f"http://{AGENT_HOST}:{AGENT_PORT}"
FINAL_ANSWER_MARKER = "<!-- agentbox:final-answer -->"
agent_process = None


def agent_health():
    try:
        with urlopen(f"{AGENT_URL}/health", timeout=2) as response:
            return json.loads(response.read().decode("utf-8"))
    except (OSError, URLError, json.JSONDecodeError):
        return None


def stop_agent():
    global agent_process
    if agent_process and agent_process.poll() is None:
        agent_process.terminate()
        try:
            agent_process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            agent_process.kill()
    agent_process = None


def start_agent():
    global agent_process
    health = agent_health()
    if health:
        return health
    node = shutil.which("node")
    if not node:
        raise RuntimeError("未找到 Node.js")
    agent_process = subprocess.Popen(
        [node, str(ROOT / "src" / "agent-server.js")],
        cwd=ROOT,
        env=os.environ.copy(),
    )
    atexit.register(stop_agent)
    deadline = time.time() + 90
    while time.time() < deadline:
        if agent_process.poll() is not None:
            raise RuntimeError("Agent 后端启动失败，请检查 .env 和终端错误信息")
        health = agent_health()
        if health:
            return health
        time.sleep(0.5)
    raise RuntimeError("Agent 后端启动超时")


def text_content(content):
    if isinstance(content, str):
        return content
    if not isinstance(content, list):
        return None
    parts = []
    for part in content:
        if isinstance(part, str):
            parts.append(part)
        elif isinstance(part, dict) and isinstance(part.get("text"), str):
            parts.append(part["text"])
        elif isinstance(getattr(part, "text", None), str):
            parts.append(part.text)
    return "\n".join(parts) if parts else None


def normalize_history(history):
    normalized = []
    for item in history or []:
        if isinstance(item, dict):
            role = item.get("role")
            content = item.get("content")
        else:
            role = getattr(item, "role", None)
            content = getattr(item, "content", None)
        content = text_content(content)
        if role == "assistant" and content and FINAL_ANSWER_MARKER in content:
            content = content.split(FINAL_ANSWER_MARKER, 1)[1].strip()
            if content.startswith("### 最终结果"):
                content = content[len("### 最终结果"):].strip()
        if role in {"user", "assistant"} and content:
            normalized.append({"role": role, "content": content})
    return normalized


def render_json(value):
    if value in ({}, [], None, ""):
        return "无"
    text = json.dumps(value, ensure_ascii=False, indent=2).replace("```", "'''" )
    return f"```json\n{text}\n```"


def render_process(tool_runs, tool_order, status, collapsed=False):
    if not tool_order:
        return f"- {status}"

    lines = []
    for index in tool_order:
        run = tool_runs[index]
        lines.extend([
            f"#### 工具 {index} · `{run.get('tool', 'unknown')}`（{run.get('label', '工具操作')}）",
            "**输入参数**",
            render_json(run.get("input")),
        ])
        run_status = run.get("status")
        if run_status == "success":
            lines.append(f"**结果：✅ 成功** — {run.get('summary', '工具执行成功。')}")
        elif run_status == "error":
            lines.append(f"**结果：❌ 失败** — {run.get('summary', '工具执行失败。')}")
        else:
            lines.append("**结果：⏳ 执行中**")
        preview = str(run.get("preview", "")).strip()
        if preview:
            preview = preview.replace("```", "'''")
            lines.extend(["**返回预览**", f"```text\n{preview}\n```"])

    body = "\n\n".join(lines)
    if collapsed:
        return (
            f"<details>\n<summary>查看工具执行过程（{len(tool_order)} 个工具）</summary>\n\n"
            f"{body}\n\n</details>"
        )
    return f"### 执行过程\n\n> {status}\n\n{body}"


def render_final(tool_runs, tool_order, answer):
    if not tool_order:
        return answer
    process = render_process(tool_runs, tool_order, "执行完成", collapsed=True)
    return f"{process}\n\n{FINAL_ANSWER_MARKER}\n\n### 最终结果\n\n{answer}"


def reply(message, history):
    safe_history = normalize_history(history)
    request = Request(
        f"{AGENT_URL}/chat",
        data=json.dumps({"message": message, "history": safe_history}).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    status = "正在分析…"
    tool_runs = {}
    tool_order = []
    yield render_process(tool_runs, tool_order, status)
    try:
        with urlopen(request, timeout=300) as response:
            final_received = False
            for raw_line in response:
                line = raw_line.decode("utf-8").strip()
                if not line:
                    continue
                event = json.loads(line)
                event_type = event.get("type")
                text = str(event.get("text", "")).strip()
                if event_type == "status":
                    status = text or status
                    yield render_process(tool_runs, tool_order, status)
                elif event_type == "tool_start":
                    index = int(event.get("index", len(tool_order) + 1))
                    tool_runs[index] = event
                    if index not in tool_order:
                        tool_order.append(index)
                    yield render_process(tool_runs, tool_order, status)
                elif event_type == "tool_result":
                    index = int(event.get("index", len(tool_order) + 1))
                    tool_runs.setdefault(index, {}).update(event)
                    if index not in tool_order:
                        tool_order.append(index)
                    yield render_process(tool_runs, tool_order, status)
                elif event_type == "final":
                    final_received = True
                    yield render_final(tool_runs, tool_order, text or "Agent 没有返回文本。")
                elif event_type == "error":
                    final_received = True
                    yield render_final(tool_runs, tool_order, text or "运行失败。")
            if not final_received:
                yield "运行失败：Agent 流式响应意外结束。"
    except HTTPError as error:
        try:
            body = json.loads(error.read().decode("utf-8"))
            detail = body.get("error", error.reason)
        except (json.JSONDecodeError, UnicodeDecodeError):
            detail = error.reason
        yield f"运行失败：{detail}"
    except Exception as error:
        yield f"运行失败：{error}"


FRONTEND_PATH = ROOT / "web" / "index.html"


class ThreadingHTTPServer(ThreadingMixIn, HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


class UIHandler(BaseHTTPRequestHandler):
    server_version = "agentbox/0.3"

    def log_message(self, format_string, *args):
        return

    def send_bytes(self, status, body, content_type):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def send_text(self, status, text, content_type="text/plain; charset=utf-8"):
        self.send_bytes(status, text.encode("utf-8"), content_type)

    def do_GET(self):
        if self.path == "/":
            self.send_bytes(200, FRONTEND_PATH.read_bytes(), "text/html; charset=utf-8")
        elif self.path == "/health":
            self.send_text(200, '{"ok":true}', "application/json; charset=utf-8")
        elif self.path == "/favicon.ico":
            self.send_response(204)
            self.end_headers()
        else:
            self.send_text(404, "Not found")

    def do_POST(self):
        if self.path != "/api/chat":
            self.send_text(404, "Not found")
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if length <= 0 or length > 1024 * 1024:
                raise ValueError("请求大小无效")
            payload = json.loads(self.rfile.read(length).decode("utf-8"))
            message = payload.get("message")
            history = payload.get("history", [])
            if not isinstance(message, str) or not message.strip() or not isinstance(history, list):
                raise ValueError("message 或 history 格式无效")
        except (ValueError, UnicodeDecodeError, json.JSONDecodeError) as error:
            self.send_text(400, "请求无效：{}".format(error))
            return

        self.send_response(200)
        self.send_header("Content-Type", "application/x-ndjson; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "close")
        self.end_headers()
        self.close_connection = True
        try:
            for text in reply(message.strip(), history):
                line = json.dumps({"text": text}, ensure_ascii=False) + "\n"
                self.wfile.write(line.encode("utf-8"))
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            pass


def serve_ui():
    port = int(os.getenv("AGENTBOX_UI_PORT", os.getenv("GRADIO_SERVER_PORT", "7860")))
    server = ThreadingHTTPServer(("127.0.0.1", port), UIHandler)
    url = "http://127.0.0.1:{}".format(port)
    print("本地界面：{}".format(url))
    open_browser = os.getenv("AGENTBOX_UI_INBROWSER", os.getenv("GRADIO_INBROWSER", "1")) == "1"
    if open_browser:
        threading.Timer(0.2, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("正在停止 agentbox…")
    finally:
        server.server_close()
        stop_agent()


if __name__ == "__main__":
    health = start_agent()
    print(f"Agent 已就绪：{health['model']} + {health['mcp']}")
    serve_ui()
