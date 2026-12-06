import atexit
import json
import os
from pathlib import Path
import shutil
import subprocess
import time
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from dotenv import load_dotenv


ROOT = Path(__file__).resolve().parent
load_dotenv(ROOT / ".env")
os.environ.setdefault("GRADIO_ANALYTICS_ENABLED", "False")
print("正在加载 Gradio，请稍候…")
import gradio as gr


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


demo = gr.ChatInterface(
    fn=reply,
    title="agentbox",
    description=(
        "描述你想完成的任务，智能体可以通过联网搜索、浏览网页和调用工具，"
        "自主收集信息并协助你完成任务。\n\n"
        "<details>\n"
        "<summary><strong>使用须知</strong></summary>\n\n"
        "🔒 **独立浏览器环境：** 智能体不会读取你日常浏览器的登录状态。"
        "登录信息可能会暂时保留，以便继续完成任务；请勿登录不必要的敏感账户。\n\n"
        "⚠️ **需要人工操作：** 遇到登录、验证码或其他身份验证时，"
        "请在打开的浏览器中手动完成，然后回到对话中回复“继续”。\n\n"
        "</details>"
    ),
    textbox=gr.Textbox(
        placeholder="输入你希望智能体完成的任务……",
        container=False,
    ),
)


if __name__ == "__main__":
    health = start_agent()
    print(f"Agent 已就绪：{health['model']} + {health['mcp']}")
    demo.launch(
        server_name="127.0.0.1",
        server_port=int(os.getenv("GRADIO_SERVER_PORT", "7860")),
        inbrowser=os.getenv("GRADIO_INBROWSER", "1") == "1",
    )
