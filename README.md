# agentbox

版本：v0.3  
原则：极简、可控

这是一个基于 LangGraph 和 Playwright MCP 的智能浏览器 Agent。你可以描述想完成的任务，智能体会在需要时联网搜索、浏览网页并调用工具。

## 环境

- Node.js 20+
- Python 3.10+
- DeepSeek 或 OpenAI API Key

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

## 启动

```bash
npm start
```

首次启动会自动安装依赖、创建 Python 虚拟环境，然后打开 `http://127.0.0.1:7860`。

普通对话不会调用浏览器。智能体使用独立的浏览器环境，不会读取日常浏览器的登录状态。默认模式下，登录信息会保存在项目专用的浏览器配置中，以便后续继续任务；启用 `AGENTBOX_ISOLATED=1` 后，登录状态仅在当前运行期间保留。

遇到登录、验证码或其他身份验证时，请在打开的浏览器中手动完成，然后回到对话中回复“继续”。请勿登录不必要的敏感账户。

## 验证

```bash
npm run doctor
npm test
```
