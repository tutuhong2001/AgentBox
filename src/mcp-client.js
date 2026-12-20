import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const artifactDir = join(projectRoot, '.tmp', 'browser-artifacts');
const defaultPolicyPath = join(projectRoot, 'config', 'mcp-tools.json');
const supportedBrowsers = new Set(['chrome', 'firefox', 'webkit', 'msedge']);
const artifactTools = new Set(['browser_snapshot', 'browser_take_screenshot']);
const playwrightTools = new Set([
  'browser_navigate',
  'browser_navigate_back',
  'browser_snapshot',
  'browser_click',
  'browser_type',
  'browser_fill_form',
  'browser_press_key',
  'browser_select_option',
  'browser_wait_for',
  'browser_tabs',
  'browser_close',
  'browser_evaluate',
  'browser_console_messages',
  'browser_take_screenshot',
]);

export function redirectArtifactArgs(name, args = {}) {
  const redirected = { ...args };
  if (!artifactTools.has(name) || typeof redirected.filename !== 'string') return redirected;
  let filename = redirected.filename.trim().split(/[\\/]/).pop();
  filename = filename?.replace(/[<>:"|?*\u0000-\u001f]/g, '_');
  if (!filename || filename === '.' || filename === '..') {
    filename = name === 'browser_snapshot' ? 'snapshot.yml' : 'screenshot.png';
  }
  redirected.filename = join('.tmp', 'browser-artifacts', filename);
  return redirected;
}

function browserName() {
  const browser = (process.env.AGENTBOX_BROWSER || (process.platform === 'win32' ? 'msedge' : 'firefox'))
    .trim()
    .toLowerCase();
  if (!supportedBrowsers.has(browser)) {
    throw new Error(`不支持的浏览器：${browser}；可选 chrome、firefox、webkit 或 msedge`);
  }
  return browser;
}

function parseJsonArray(value, fallback, label) {
  if (!value?.trim()) return fallback;
  let parsed;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error(`${label} 必须是 JSON 数组`);
  }
  if (!Array.isArray(parsed) || !parsed.every(item => typeof item === 'string')) {
    throw new Error(`${label} 必须是字符串 JSON 数组`);
  }
  return parsed;
}

function globMatches(pattern, value) {
  const escaped = String(pattern)
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replaceAll('*', '.*');
  return new RegExp(`^${escaped}$`, 'i').test(value);
}

export function toolAllowed(policy = {}, toolName) {
  const allow = Array.isArray(policy.allow) && policy.allow.length ? policy.allow : ['*'];
  const deny = Array.isArray(policy.deny) ? policy.deny : [];
  return allow.some(pattern => globMatches(pattern, toolName)) &&
    !deny.some(pattern => globMatches(pattern, toolName));
}

function loadPolicies() {
  const configuredPath = process.env.AGENTBOX_MCP_POLICY?.trim();
  const policyPath = configuredPath ? resolve(projectRoot, configuredPath) : defaultPolicyPath;
  if (!existsSync(policyPath)) return {};
  try {
    return JSON.parse(readFileSync(policyPath, 'utf8'));
  } catch (error) {
    throw new Error(`无法读取 MCP 策略 ${policyPath}：${error.message}`);
  }
}

function renderToolResult(result) {
  return (result.content ?? []).map(item => {
    if (item.type === 'text') return item.text;
    if (item.type === 'image') return `[图片：${item.mimeType ?? '未知格式'}]`;
    return `[${item.type} 结果]`;
  }).join('\n').slice(0, 30_000);
}

function exposedToolName(provider, originalName) {
  if (provider === 'playwright') return originalName;
  const raw = `${provider}__${originalName}`;
  const sanitized = raw.replace(/[^a-zA-Z0-9_-]/g, '_');
  if (sanitized.length <= 64) return sanitized;
  const digest = createHash('sha256').update(raw).digest('hex').slice(0, 8);
  return `${sanitized.slice(0, 55)}_${digest}`;
}

function providerLabel(provider) {
  return { playwright: 'Browser', gmail: 'Gmail', github: 'GitHub' }[provider] ?? provider;
}

function playwrightTransport() {
  mkdirSync(artifactDir, { recursive: true });
  const args = [
    join(projectRoot, 'node_modules', '@playwright', 'mcp', 'cli.js'),
    '--browser', browserName(),
    '--output-dir', artifactDir,
    '--ignore-roots',
  ];
  if (process.env.AGENTBOX_ISOLATED === '1') {
    args.push('--isolated');
  } else {
    args.push('--user-data-dir', join(projectRoot, '.browser-profile'));
  }
  if (process.env.AGENTBOX_HEADLESS === '1') args.push('--headless');
  return new StdioClientTransport({
    command: process.execPath,
    args,
    cwd: projectRoot,
    stderr: 'pipe',
  });
}

function gmailTransport() {
  const command = process.env.AGENTBOX_GMAIL_MCP_COMMAND?.trim() || 'gws';
  const args = parseJsonArray(process.env.AGENTBOX_GMAIL_MCP_ARGS, ['mcp'], 'AGENTBOX_GMAIL_MCP_ARGS');
  const env = {};
  const inheritedKeys = [
    'GOOGLE_WORKSPACE_CLI_CLIENT_ID',
    'GOOGLE_WORKSPACE_CLI_CLIENT_SECRET',
    'HTTP_PROXY',
    'HTTPS_PROXY',
    'ALL_PROXY',
    'NO_PROXY',
    'http_proxy',
    'https_proxy',
    'all_proxy',
    'no_proxy',
  ];
  for (const key of inheritedKeys) {
    const value = process.env[key]?.trim();
    if (value) env[key] = value;
  }
  return new StdioClientTransport({ command, args, cwd: projectRoot, env, stderr: 'pipe' });
}

function githubTransport() {
  const url = process.env.GITHUB_MCP_URL?.trim() || 'https://api.githubcopilot.com/mcp/';
  const token = process.env.AGENTBOX_GITHUB_TOKEN?.trim();
  if (!token) throw new Error('缺少 AGENTBOX_GITHUB_TOKEN');
  return new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
}

export class AgentboxMcpClient {
  constructor() {
    this.policies = loadPolicies();
    this.providers = new Map();
    this.toolRoutes = new Map();
    this.tools = [];
    this.providerStatus = {};
  }

  async connectProvider(provider, transportFactory, { required = false, toolFilter } = {}) {
    const policy = this.policies[provider] ?? {};
    if (policy.enabled === false) {
      this.providerStatus[provider] = { state: 'disabled', tools: 0 };
      return;
    }

    let client;
    try {
      const transport = transportFactory();
      let serverErrors = '';
      transport.stderr?.on('data', chunk => {
        serverErrors = (serverErrors + String(chunk)).slice(-4_000);
      });
      client = new Client({ name: `agentbox-${provider}`, version: '0.3.0' });
      await client.connect(transport);
      const listed = await client.listTools();
      const available = listed.tools.filter(tool =>
        (!toolFilter || toolFilter(tool)) && toolAllowed(policy, tool.name));

      if (required && (!available.some(tool => tool.name === 'browser_navigate') ||
          !available.some(tool => tool.name === 'browser_snapshot'))) {
        throw new Error('Playwright MCP 缺少 browser_navigate 或 browser_snapshot');
      }
      if (!required && available.length === 0) {
        throw new Error(`${providerLabel(provider)} MCP 没有可用工具，请检查服务与策略配置`);
      }

      for (const tool of available) {
        const exposedName = exposedToolName(provider, tool.name);
        if (this.toolRoutes.has(exposedName)) {
          throw new Error(`MCP 工具名称冲突：${exposedName}`);
        }
        this.toolRoutes.set(exposedName, { provider, originalName: tool.name, client });
        this.tools.push({
          ...tool,
          name: exposedName,
          description: `[${providerLabel(provider)}] ${tool.description ?? tool.name}`,
        });
      }
      this.providers.set(provider, { client, getServerErrors: () => serverErrors });
      this.providerStatus[provider] = { state: 'connected', tools: available.length };
    } catch (error) {
      if (client) await client.close().catch(() => {});
      this.providerStatus[provider] = { state: 'error', tools: 0, error: error.message };
      if (required) throw error;
    }
  }

  async connect() {
    await this.connectProvider('playwright', playwrightTransport, {
      required: true,
      toolFilter: tool => playwrightTools.has(tool.name),
    });

    const optional = [];
    if (process.env.AGENTBOX_GMAIL_MCP === '1') {
      optional.push(this.connectProvider('gmail', gmailTransport, {
        toolFilter: tool => /^gmail(?:[_.:-]|$)/i.test(tool.name),
      }));
    } else {
      this.providerStatus.gmail = { state: 'disabled', tools: 0 };
    }
    if (process.env.AGENTBOX_GITHUB_MCP === '1') {
      optional.push(this.connectProvider('github', githubTransport));
    } else {
      this.providerStatus.github = { state: 'disabled', tools: 0 };
    }
    await Promise.all(optional);
  }

  status() {
    return structuredClone(this.providerStatus);
  }

  openAiTools() {
    return this.tools.map(tool => ({
      type: 'function',
      function: {
        name: tool.name,
        description: tool.description ?? tool.name,
        parameters: tool.inputSchema ?? { type: 'object', properties: {} },
      },
    }));
  }

  async call(name, args) {
    const route = this.toolRoutes.get(name);
    if (!route) throw new Error(`不允许调用 MCP 工具：${name}`);
    const callArgs = route.provider === 'playwright'
      ? redirectArtifactArgs(route.originalName, args)
      : args;
    const result = await route.client.callTool({ name: route.originalName, arguments: callArgs });
    const text = renderToolResult(result);
    if (result.isError) throw new Error(text || `${name} 调用失败`);
    return text || '工具执行成功，但没有文本结果。';
  }

  async close() {
    await Promise.allSettled([...this.providers.values()].map(({ client }) => client.close()));
  }
}

// 保留旧名称，避免外部脚本在升级时立即失效。
export const PlaywrightMcpClient = AgentboxMcpClient;
