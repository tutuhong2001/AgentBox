# agentbox

版本：v0.3  
原则：极简、可控

这是一个基于 LangGraph 和 Playwright MCP 的智能浏览器 Agent。你可以描述想完成的任务，智能体会在需要时联网搜索、浏览网页并调用工具。

## 环境

- Node.js 20+
- Python 3.6.8（精确版本）
- DeepSeek 或 OpenAI API Key

> Python 3.6 已停止官方安全维护。本项目按你的目标保留 3.6.8 兼容性，建议只在隔离、受控的本地环境中使用。

## 配置

复制 `.env.example` 为 `.env`，选择一种模型并填写密钥：

```env
LLM_PROVIDER=deepseek
DEEPSEEK_API_KEY=你的密钥
```

或：

```env
LLM_PROVIDER=openai
OPENAI_API_KEY=你的密钥
```

独立浏览器默认打开 Bing。需要更换启动页时，可在 `.env` 中配置：

```env
AGENTBOX_BROWSER_HOME=https://www.bing.com/
```

工具返回信息默认不打印、不展示。如需调试，可在 `.env` 中开启：

```env
AGENTBOX_PRINT_TOOL_RESULTS=1
```

默认关闭只会隐藏工具返回日志和界面预览；返回内容仍会传给模型，用于继续分析和完成任务。工具名称、输入参数以及成功或失败状态仍会显示。

## Gmail（GWS 只读 MCP）

项目通过本地适配器把 Google Workspace CLI（GWS）接入现有 stdio MCP 客户端。目前只开放认证状态、触发授权、搜索会话、读取会话、读取邮件和列出标签六项只读工具；发送、回复、修改和删除能力均未开放。

首次运行 `npm run chat` 时，如果 Gmail 尚未授权，会自动在后台启动 OAuth 授权并在终端输出授权链接；也可以在对话中直接要求“授权”来获取链接。也可以手动完成：

```bash
gws auth login -s gmail --readonly
```

也可以在 `.env` 中配置 `GOOGLE_WORKSPACE_CLI_CLIENT_ID` 和 `GOOGLE_WORKSPACE_CLI_CLIENT_SECRET` 代替 `~/.config/gws/client_secret.json`；环境变量优先，客户端类型仍需为桌面应用。

然后在 `.env` 中启用适配器：

```env
AGENTBOX_GMAIL_MCP=1
AGENTBOX_GMAIL_MCP_COMMAND=node
AGENTBOX_GMAIL_MCP_ARGS=["scripts/gws-gmail-mcp.js"]
```

可运行 `gws auth status` 检查登录状态。GWS 是社区维护项目，并非 Google 官方支持产品；请仅授予任务确实需要的 OAuth 权限。

## 启动

```bash
npm start
```

首次启动会自动安装依赖、创建 Python 虚拟环境，然后打开原生 HTML 前端 `http://127.0.0.1:7860`。HTML 前端只负责展示和输入，Node Agent 后端、模型调用、MCP 工具以及流式事件协议均保持不变。

Python 前端服务仅使用标准库，不需要从 PyPI 安装第三方包。

如果项目中已有其他 Python 版本创建的 `.venv`，请先删除该虚拟环境，再运行 `npm start` 让项目用 Python 3.6.8 重新创建。

普通对话不会调用浏览器。智能体使用独立的浏览器环境，不会读取日常浏览器的登录状态。默认模式下，登录信息会保存在项目专用的浏览器配置中，以便后续继续任务；启用 `AGENTBOX_ISOLATED=1` 后，登录状态仅在当前运行期间保留。

遇到登录、验证码或其他身份验证时，请在打开的浏览器中手动完成，然后回到对话中回复“继续”。请勿登录不必要的敏感账户。

## 验证

```bash
npm run doctor
npm test
```
