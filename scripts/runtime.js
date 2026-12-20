import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const isWindows = process.platform === 'win32';
export const npmCommand = isWindows ? (process.env.ComSpec || 'cmd.exe') : 'npm';
export const npmPrefixArgs = isWindows ? ['/d', '/s', '/c', 'npm'] : [];
export const venvPython = resolve(root, '.venv', isWindows ? 'Scripts/python.exe' : 'bin/python');
export const requiredPythonVersion = '3.6.8';

export function hashFile(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

export function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: 'inherit',
    shell: false,
    ...options,
  });
  if (result.error) throw new Error(`无法运行 ${command}：${result.error.message}`);
  if (result.status !== 0) throw new Error(`${command} 执行失败（退出码 ${result.status ?? 'unknown'}）`);
}

function probe(command, args) {
  const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', shell: false });
  return result.status === 0 ? String(result.stdout || result.stderr).trim() : '';
}

export function findSystemPython() {
  const localPython = process.env.LOCALAPPDATA
    ? resolve(process.env.LOCALAPPDATA, 'Programs', 'Python', 'Python36', 'python.exe')
    : null;
  const candidates = isWindows
    ? [[localPython, []], ['py', ['-3.6']], ['python', []]].filter(([command]) => command)
    : [['python3.6', []], ['python3', []], ['python', []]];
  for (const [command, prefix] of candidates) {
    const version = probe(command, [...prefix, '--version']);
    if (version === `Python ${requiredPythonVersion}`) {
      return { command, prefix, version };
    }
  }
  return null;
}

export function pythonVersion(command, prefix = []) {
  return probe(command, [...prefix, '--version']);
}

export function parseEnvFile(path = resolve(root, '.env')) {
  if (!existsSync(path)) return {};
  const values = {};
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!match) continue;
    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    } else {
      value = value.replace(/\s+#.*$/, '').trim();
    }
    values[match[1]] = value;
  }
  return values;
}

export function selectedBrowser(env = parseEnvFile()) {
  return (process.env.AGENTBOX_BROWSER || env.AGENTBOX_BROWSER ||
    (isWindows ? 'msedge' : 'firefox')).trim().toLowerCase();
}

export function validateModelConfig(env = parseEnvFile()) {
  const provider = (process.env.LLM_PROVIDER || env.LLM_PROVIDER || 'deepseek').trim().toLowerCase();
  const key = provider === 'openai'
    ? (process.env.OPENAI_API_KEY || env.OPENAI_API_KEY)
    : (process.env.DEEPSEEK_API_KEY || env.DEEPSEEK_API_KEY);
  if (!['deepseek', 'openai'].includes(provider)) {
    throw new Error('LLM_PROVIDER 只能是 deepseek 或 openai');
  }
  if (!key) {
    const keyName = provider === 'openai' ? 'OPENAI_API_KEY' : 'DEEPSEEK_API_KEY';
    throw new Error(`请先在 .env 中填写 ${keyName}`);
  }
  return provider;
}

export function nodeVersionOk() {
  return Number(process.versions.node.split('.')[0]) >= 20;
}
