#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 60_000;
const AUTH_URL_TIMEOUT_MS = 20_000;
const AUTH_LOGIN_REUSE_MS = 10 * 60_000;
const ANSI_ESCAPE_PATTERN = /\u001b\[[0-?]*[ -/]*[@-~]/g;

export const GMAIL_TOOLS = [
  {
    name: 'gmail_auth_status',
    description: '检查本机 GWS 的 Google Workspace 登录状态（只读）。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'gmail_auth_login',
    description: '开始 Gmail 只读 OAuth 授权。已授权时直接返回已授权状态；否则在后台启动授权流程并立即返回 Google 授权链接。当用户要求授权、登录或连接 Gmail 或 Google 时调用。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'gmail_search_threads',
    description: '按 Gmail 搜索语法查找邮件会话（只读）。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', minLength: 1, description: 'Gmail 搜索语法，例如 is:unread newer_than:7d' },
        maxResults: { type: 'integer', minimum: 1, maximum: 50, default: 10 },
        pageToken: { type: 'string', minLength: 1 },
        includeSpamTrash: { type: 'boolean', default: false },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'gmail_get_thread',
    description: '读取指定 Gmail 会话及其中的邮件（只读）。',
    inputSchema: {
      type: 'object',
      properties: {
        threadId: { type: 'string', minLength: 1 },
        format: { type: 'string', enum: ['minimal', 'metadata', 'full'], default: 'metadata' },
        metadataHeaders: { type: 'array', items: { type: 'string', minLength: 1 }, maxItems: 20 },
      },
      required: ['threadId'],
      additionalProperties: false,
    },
  },
  {
    name: 'gmail_get_message',
    description: '读取指定 Gmail 邮件（只读）。',
    inputSchema: {
      type: 'object',
      properties: {
        messageId: { type: 'string', minLength: 1 },
        format: { type: 'string', enum: ['minimal', 'metadata', 'full'], default: 'metadata' },
        metadataHeaders: { type: 'array', items: { type: 'string', minLength: 1 }, maxItems: 20 },
      },
      required: ['messageId'],
      additionalProperties: false,
    },
  },
  {
    name: 'gmail_list_labels',
    description: '列出 Gmail 标签（只读）。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
];

function requiredString(value, label) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${label} 不能为空`);
  return value.trim();
}

function optionalString(value, label) {
  if (value === undefined) return undefined;
  return requiredString(value, label);
}

function boundedInteger(value, label, fallback, minimum, maximum) {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${label} 必须是 ${minimum}-${maximum} 之间的整数`);
  }
  return value;
}

function messageParams(args, idKey) {
  const format = args.format ?? 'metadata';
  if (!['minimal', 'metadata', 'full'].includes(format)) {
    throw new Error('format 只能是 minimal、metadata 或 full');
  }
  const params = { userId: 'me', id: requiredString(args[idKey], idKey), format };
  if (args.metadataHeaders !== undefined) {
    if (!Array.isArray(args.metadataHeaders) || args.metadataHeaders.length > 20 ||
        !args.metadataHeaders.every(item => typeof item === 'string' && item.trim())) {
      throw new Error('metadataHeaders 必须是最多包含 20 个非空字符串的数组');
    }
    params.metadataHeaders = args.metadataHeaders.map(item => item.trim());
  }
  return params;
}

export function buildGwsArgs(name, args = {}) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('工具参数必须是对象');
  if (name === 'gmail_auth_status') return ['auth', 'status'];
  if (name === 'gmail_auth_login') return ['auth', 'login', '-s', 'gmail', '--readonly'];
  if (name === 'gmail_search_threads') {
    const params = {
      userId: 'me',
      q: requiredString(args.query, 'query'),
      maxResults: boundedInteger(args.maxResults, 'maxResults', 10, 1, 50),
      includeSpamTrash: args.includeSpamTrash === true,
    };
    const pageToken = optionalString(args.pageToken, 'pageToken');
    if (pageToken) params.pageToken = pageToken;
    return ['gmail', 'users', 'threads', 'list', '--params', JSON.stringify(params)];
  }
  if (name === 'gmail_get_thread') {
    return ['gmail', 'users', 'threads', 'get', '--params', JSON.stringify(messageParams(args, 'threadId'))];
  }
  if (name === 'gmail_get_message') {
    return ['gmail', 'users', 'messages', 'get', '--params', JSON.stringify(messageParams(args, 'messageId'))];
  }
  if (name === 'gmail_list_labels') {
    return ['gmail', 'users', 'labels', 'list', '--params', JSON.stringify({ userId: 'me' })];
  }
  throw new Error(`未知 Gmail 工具：${name}`);
}

export function resolveGwsInvocation(env = process.env, platform = process.platform) {
  const executable = env.AGENTBOX_GWS_EXECUTABLE?.trim();
  if (executable) return { command: executable, prefix: [] };

  const configuredRunJs = env.AGENTBOX_GWS_RUN_JS?.trim();
  if (configuredRunJs) {
    const runJs = resolve(configuredRunJs);
    if (!existsSync(runJs)) throw new Error(`找不到 AGENTBOX_GWS_RUN_JS：${runJs}`);
    return { command: process.execPath, prefix: [runJs] };
  }

  if (platform === 'win32') {
    const pathEntries = String(env.PATH || '').split(delimiter).filter(Boolean);
    const candidates = pathEntries.map(entry =>
      join(entry.replace(/^"|"$/g, ''), 'node_modules', '@googleworkspace', 'cli', 'run.js'));
    const runJs = candidates.find(candidate => existsSync(candidate));
    if (runJs) return { command: process.execPath, prefix: [runJs] };
    throw new Error('找不到 GWS npm 安装；请运行 npm install -g @googleworkspace/cli');
  }

  return { command: 'gws', prefix: [] };
}

export function stripAnsi(text) {
  return String(text ?? '').replace(ANSI_ESCAPE_PATTERN, '');
}

export function extractGwsAuthUrl(text) {
  const match = stripAnsi(text).match(/https:\/\/accounts\.google\.com\/[^\s"'<>]+/);
  return match ? match[0].replace(/[)\]}.,;]+$/, '') : null;
}

export function isGwsAuthorized(status) {
  if (!status || typeof status !== 'object') return false;
  const method = typeof status.auth_method === 'string' ? status.auth_method.trim().toLowerCase() : '';
  return (Boolean(method) && method !== 'none') ||
    status.encrypted_credentials_exists === true ||
    status.plain_credentials_exists === true;
}

export function runGws(args, { env = process.env, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const invocation = resolveGwsInvocation(env);
  return new Promise((resolvePromise, reject) => {
    const child = spawn(invocation.command, [...invocation.prefix, ...args], {
      cwd: projectRoot,
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let outputBytes = 0;
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolvePromise(value);
    };
    const append = (target, chunk) => {
      outputBytes += chunk.length;
      if (outputBytes > MAX_OUTPUT_BYTES) {
        child.kill();
        finish(new Error('GWS 返回内容超过 2 MB，已终止'));
        return target;
      }
      return target + chunk.toString('utf8');
    };
    child.stdout.on('data', chunk => { stdout = append(stdout, chunk); });
    child.stderr.on('data', chunk => { stderr = append(stderr, chunk); });
    child.on('error', error => finish(new Error(`无法启动 GWS：${error.message}`)));
    child.on('close', code => {
      if (settled) return;
      if (code !== 0) {
        const detail = (stderr || stdout || `退出码 ${code}`).trim().slice(0, 4_000);
        finish(new Error(`GWS 调用失败：${detail}`));
        return;
      }
      const text = stdout.trim() || '{}';
      try {
        finish(null, JSON.stringify(JSON.parse(text), null, 2));
      } catch {
        finish(null, text);
      }
    });
    const timer = setTimeout(() => {
      child.kill();
      finish(new Error(`GWS 调用超过 ${timeoutMs}ms，已终止`));
    }, timeoutMs);
  });
}

let authLogin = null;

function createGwsAuthLogin() {
  const invocation = resolveGwsInvocation(process.env);
  const child = spawn(invocation.command, [...invocation.prefix, ...buildGwsArgs('gmail_auth_login')], {
    cwd: projectRoot,
    env: process.env,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const login = {
    child,
    state: 'starting',
    url: null,
    error: null,
    startedAt: Date.now(),
    ready: null,
  };
  login.ready = new Promise(resolveReady => {
    let settled = false;
    let timer = null;
    let output = '';
    let outputBytes = 0;
    const settle = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveReady(login);
    };
    const detectUrl = () => {
      if (login.url || login.state !== 'starting') return;
      const url = extractGwsAuthUrl(output);
      if (!url) return;
      login.url = url;
      login.state = 'pending';
      login.error = null;
      settle();
    };
    const handleOutput = chunk => {
      if (login.state === 'failed' || login.state === 'completed') return;
      outputBytes += chunk.length;
      if (outputBytes > MAX_OUTPUT_BYTES) {
        login.state = 'failed';
        login.error = 'GWS 授权输出超过 2 MB，已终止';
        child.kill();
        settle();
        return;
      }
      output = (output + chunk.toString('utf8')).slice(-8_000);
      if (!login.url && login.state === 'starting') detectUrl();
    };
    child.stdout.on('data', handleOutput);
    child.stderr.on('data', handleOutput);
    child.on('error', error => {
      if (login.state !== 'starting') return;
      login.state = 'failed';
      login.error = `无法启动 GWS 授权：${error.message}`;
      settle();
    });
    child.on('close', (code, signal) => {
      if (login.state === 'starting') detectUrl();
      if (login.state === 'starting') {
        const detail = stripAnsi(output).trim().slice(0, 1_500);
        login.state = 'failed';
        login.error = `GWS 授权未返回授权链接：${detail || `退出码 ${code ?? signal ?? 'unknown'}`}`;
        settle();
      } else if (login.state === 'pending') {
        login.state = code === 0 ? 'completed' : 'failed';
        if (code !== 0) {
          const detail = stripAnsi(output).trim().slice(-1_500);
          login.error = `GWS 授权失败（退出码 ${code ?? signal ?? 'unknown'}）${detail ? `：${detail}` : ''}`;
        }
      }
      if (authLogin === login) login.child = null;
    });
    timer = setTimeout(() => {
      if (login.state !== 'starting') return;
      login.state = 'failed';
      login.error = `等待 GWS 授权链接超时（${AUTH_URL_TIMEOUT_MS}ms）`;
      child.kill();
      settle();
    }, AUTH_URL_TIMEOUT_MS);
  });
  return login;
}

process.once('exit', () => {
  try {
    authLogin?.child?.kill();
  } catch {}
});

async function readGwsAuthStatus() {
  const text = await runGws(['auth', 'status']);
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`无法解析 GWS 授权状态：${text.slice(0, 200)}`);
  }
}

async function gmailAuthLogin() {
  const status = await readGwsAuthStatus();
  if (isGwsAuthorized(status)) {
    return {
      ok: true,
      authorized: true,
      state: 'authorized',
      message: 'Gmail 已授权，无需重复登录。',
    };
  }

  if (authLogin && ['starting', 'pending'].includes(authLogin.state)) {
    if (Date.now() - authLogin.startedAt > AUTH_LOGIN_REUSE_MS) {
      authLogin.child?.kill();
      authLogin = null;
    } else {
      if (authLogin.state === 'starting') await authLogin.ready;
      if (authLogin.state === 'completed') {
        return {
          ok: true,
          authorized: true,
          state: 'authorized',
          url: authLogin.url,
          message: 'Gmail 授权已完成。',
        };
      }
      if (authLogin.state === 'pending' && authLogin.url) {
        return {
          ok: true,
          authorized: false,
          state: 'pending',
          already_running: true,
          url: authLogin.url,
          message: 'Gmail 授权流程已在进行中，请在浏览器打开以下链接完成授权。',
        };
      }
      if (authLogin.state === 'failed') throw new Error(authLogin.error || 'Gmail 授权启动失败');
    }
  }

  const login = createGwsAuthLogin();
  authLogin = login;
  await login.ready;
  if (login.state === 'failed' || !login.url) {
    throw new Error(login.error || 'GWS 未返回授权链接');
  }
  const completed = login.state === 'completed';
  return {
    ok: true,
    authorized: completed,
    state: completed ? 'authorized' : 'pending',
    already_running: false,
    url: login.url,
    message: completed
      ? 'Gmail 授权已完成。'
      : '请在浏览器打开以下链接完成 Gmail 只读授权；完成后可调用 gmail_auth_status 检查授权状态。',
  };
}

export function createGmailMcpServer() {
  const server = new Server(
    { name: 'agentbox-gws-gmail', version: '0.1.0' },
    { capabilities: { tools: {} } },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: GMAIL_TOOLS }));
  server.setRequestHandler(CallToolRequestSchema, async request => {
    try {
      if (request.params.name === 'gmail_auth_login') {
        const result = await gmailAuthLogin();
        return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
      }
      const text = await runGws(buildGwsArgs(request.params.name, request.params.arguments ?? {}));
      return { content: [{ type: 'text', text }] };
    } catch (error) {
      return { isError: true, content: [{ type: 'text', text: error.message }] };
    }
  });
  return server;
}

async function main() {
  const server = createGmailMcpServer();
  await server.connect(new StdioServerTransport());
  console.error('AgentBox GWS Gmail MCP adapter running on stdio');
}

const isDirect = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isDirect) {
  main().catch(error => {
    console.error(`Gmail MCP adapter failed: ${error.message}`);
    process.exit(1);
  });
}
