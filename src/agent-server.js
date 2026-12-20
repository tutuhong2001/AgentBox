import 'dotenv/config';
import http from 'node:http';
import OpenAI from 'openai';
import { createAgentboxAgent } from './agent.js';
import { resolveLlmConfig } from './llm-config.js';
import { AgentboxMcpClient } from './mcp-client.js';

const host = '127.0.0.1';
const port = Number(process.env.AGENT_SERVER_PORT || 8765);
const browserHome = (process.env.AGENTBOX_BROWSER_HOME || 'https://www.bing.com/').trim();
const printToolResults = process.env.AGENTBOX_PRINT_TOOL_RESULTS === '1';
const config = resolveLlmConfig();
const llm = new OpenAI({ apiKey: config.apiKey, baseURL: config.baseURL });
const mcp = new AgentboxMcpClient();

function json(response, status, value) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(value));
}

function toolLabel(name) {
  if (name.startsWith('gmail__')) return `Gmail：${name.slice('gmail__'.length)}`;
  if (name.startsWith('github__')) return `GitHub：${name.slice('github__'.length)}`;
  const labels = {
    browser_navigate: '打开网页',
    browser_navigate_back: '返回上一页',
    browser_snapshot: '读取页面',
    browser_click: '点击页面元素',
    browser_type: '输入内容',
    browser_fill_form: '填写表单',
    browser_select_option: '选择选项',
    browser_press_key: '执行按键操作',
    browser_wait_for: '等待页面响应',
    browser_take_screenshot: '截取页面',
    browser_tabs: '管理浏览器标签页',
    browser_close: '关闭页面',
    browser_console_messages: '读取浏览器控制台',
    browser_evaluate: '执行页面操作',
  };
  return labels[name] || name;
}

function shortText(content, limit = 240) {
  const text = String(content ?? '').replace(/\s+/g, ' ').trim();
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

function parseToolArguments(raw) {
  try {
    return JSON.parse(raw || '{}');
  } catch {
    return { raw: shortText(raw) };
  }
}

function isSensitive(value) {
  return /password|passwd|token|secret|cookie|authorization|api[_-]?key|verification[_-]?code|otp|密码|验证码/i
    .test(String(value ?? ''));
}

function sanitizeValue(value, key = '', context = '') {
  if (isSensitive(key) || (['value', 'text'].includes(key) && isSensitive(context))) return '***';
  if (typeof value === 'string') return shortText(value);
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) {
    const items = value.slice(0, 10).map(item => sanitizeValue(item, '', context));
    if (value.length > 10) items.push(`…其余 ${value.length - 10} 项已省略`);
    return items;
  }
  if (typeof value === 'object') {
    const localContext = [value.name, value.label, value.element, context].filter(Boolean).join(' ');
    const entries = Object.entries(value);
    const result = Object.fromEntries(entries.slice(0, 12).map(([childKey, childValue]) => [
      childKey,
      sanitizeValue(childValue, childKey, localContext),
    ]));
    if (entries.length > 12) result._省略 = `其余 ${entries.length - 12} 个参数`;
    return result;
  }
  return shortText(value);
}

function toolSuccessSummary(name) {
  if (name.startsWith('gmail__')) return 'Gmail 操作已完成。';
  if (name.startsWith('github__')) return 'GitHub 操作已完成。';
  const summaries = {
    browser_navigate: '页面已打开，并获取了当前页面状态。',
    browser_navigate_back: '已返回上一页，并获取了当前页面状态。',
    browser_snapshot: '已读取当前页面的结构和可交互内容。',
    browser_click: '点击已完成，并获取了操作后的页面状态。',
    browser_type: '内容已输入，并获取了操作后的页面状态。',
    browser_fill_form: '表单已填写，并获取了操作后的页面状态。',
    browser_press_key: '按键操作已完成。',
    browser_select_option: '选项已选择，并获取了操作后的页面状态。',
    browser_wait_for: '等待已完成，并重新读取了页面状态。',
    browser_tabs: '浏览器标签页操作已完成。',
    browser_close: '页面已关闭。',
    browser_evaluate: '页面操作已执行。',
    browser_console_messages: '已读取浏览器控制台消息。',
    browser_take_screenshot: '页面截图已生成。',
  };
  return summaries[name] || '工具执行成功。';
}

function resultPreview(content, maxLines = 6, maxLength = 600) {
  const ignored = /^(?:```|### (?:Ran Playwright code|Page state)|await page\.|\/\/)/;
  const lines = String(content ?? '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line && !ignored.test(line));
  const priority = lines.filter(line => /Page (?:URL|Title)|页面(?:地址|标题)|\bURL\b|\bTitle\b/i.test(line));
  const ordered = [...priority, ...lines];
  const selected = [];
  for (const line of ordered) {
    const normalized = shortText(line, 220);
    if (!selected.includes(normalized)) selected.push(normalized);
    if (selected.length >= maxLines) break;
  }
  const preview = selected.join('\n');
  return preview.length > maxLength ? `${preview.slice(0, maxLength)}…` : preview;
}

function nodeMessages(update, node) {
  const messages = update?.[node]?.messages;
  if (!messages) return [];
  return Array.isArray(messages) ? messages : [messages];
}

async function requestBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 1_000_000) throw new Error('请求内容过大');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

function conversation(history, message) {
  const messages = [];
  for (const item of history ?? []) {
    if (['user', 'assistant'].includes(item?.role) && typeof item.content === 'string') {
      messages.push({ role: item.role, content: item.content });
    }
  }
  messages.push({ role: 'user', content: String(message ?? '') });
  return messages;
}

async function ensureGmailAuthorization() {
  if (process.env.AGENTBOX_GMAIL_MCP !== '1') return;
  if (mcp.status().gmail?.state !== 'connected') return;
  const toolName = 'gmail__gmail_auth_login';
  if (!mcp.openAiTools().some(item => item.function?.name === toolName)) return;
  try {
    const result = await mcp.call(toolName, {});
    const payload = JSON.parse(result);
    if (payload.authorized || !payload.url) return;
    console.log('\nGmail 尚未授权（只读），请打开以下链接完成 Google 授权：');
    console.log(payload.url);
    console.log('完成授权后可直接在对话中使用 Gmail 工具。\n');
  } catch (error) {
    console.warn(`Gmail 授权自动启动失败：${error.message}`);
  }
}

await mcp.connect();
await ensureGmailAuthorization();
try {
  await mcp.call('browser_navigate', { url: browserHome });
} catch (error) {
  console.warn(`浏览器启动页打开失败：${error.message}`);
  await mcp.call('browser_snapshot', {});
}
const graph = createAgentboxAgent({ llm, model: config.model, mcp, printToolResults });
let queue = Promise.resolve();

const server = http.createServer((request, response) => {
  if (request.method === 'GET' && request.url === '/health') {
    return json(response, 200, { ready: true, model: `${config.label}/${config.model}`, mcp: mcp.status() });
  }
  if (request.method === 'POST' && request.url === '/chat') {
    queue = queue.then(async () => {
      const body = await requestBody(request);
      if (!String(body.message ?? '').trim()) throw new Error('消息不能为空');

      response.writeHead(200, {
        'Content-Type': 'application/x-ndjson; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
        'X-Content-Type-Options': 'nosniff',
      });
      const send = value => response.write(`${JSON.stringify(value)}\n`);
      const toolCalls = new Map();
      let toolIndex = 0;
      let finalReply = '';

      send({ type: 'status', text: '正在分析…' });
      const stream = await graph.stream({
        messages: conversation(body.history, body.message),
        iterations: 0,
        status: 'running',
      }, { recursionLimit: 100, streamMode: 'updates' });

      for await (const update of stream) {
        for (const message of nodeMessages(update, 'agent')) {
          const calls = message.tool_calls ?? [];
          for (const call of calls) {
            const name = call.function?.name || '未知工具';
            const record = {
              index: ++toolIndex,
              tool: name,
              label: toolLabel(name),
              input: sanitizeValue(parseToolArguments(call.function?.arguments)),
            };
            toolCalls.set(call.id, record);
            send({ type: 'tool_start', ...record });
          }
          if (!calls.length && message.role === 'assistant' && message.content) {
            finalReply = message.content;
          }
        }

        const toolMessages = nodeMessages(update, 'tools');
        for (const message of toolMessages) {
          const record = toolCalls.get(message.tool_call_id) || {
            index: ++toolIndex,
            tool: 'unknown',
            label: '工具操作',
            input: {},
          };
          const content = String(message.content ?? '');
          if (content.startsWith('工具错误：')) {
            send({
              type: 'tool_result',
              ...record,
              status: 'error',
              summary: '工具执行失败。',
              preview: printToolResults
                ? shortText(content.replace(/^工具错误：/, ''), 300)
                : '',
            });
          } else {
            send({
              type: 'tool_result',
              ...record,
              status: 'success',
              summary: toolSuccessSummary(record.tool),
              preview: printToolResults ? resultPreview(content) : '',
            });
          }
        }
        if (toolMessages.length) send({ type: 'status', text: '正在分析工具结果…' });
      }

      send({ type: 'final', text: finalReply || 'Agent 没有返回文本。' });
      response.end();
    }).catch(error => {
      if (!response.headersSent) return json(response, 500, { error: error.message });
      if (!response.writableEnded) {
        response.write(`${JSON.stringify({ type: 'error', text: `运行失败：${error.message}` })}\n`);
        response.end();
      }
    });
    return;
  }
  json(response, 404, { error: 'Not found' });
});

server.listen(port, host, () => {
  console.log(`Agent ready: http://${host}:${port} (${config.label}/${config.model})`);
  console.log(`MCP: ${JSON.stringify(mcp.status())}`);
});

async function shutdown() {
  server.close();
  await mcp.close();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
