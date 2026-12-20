import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  findSystemPython,
  hashFile,
  nodeVersionOk,
  npmCommand,
  npmPrefixArgs,
  parseEnvFile,
  pythonVersion,
  requiredPythonVersion,
  root,
  run,
  selectedBrowser,
  validateModelConfig,
  venvPython,
} from './runtime.js';

const lockPath = resolve(root, 'package-lock.json');
const nodeMarker = resolve(root, 'node_modules', '.agentbox-lock');
const requirementsPath = resolve(root, 'requirements.txt');
const requirementsMarker = resolve(root, '.venv', '.agentbox-requirements');
const envPath = resolve(root, '.env');
const envExamplePath = resolve(root, '.env.example');

function ensureNodeVersion() {
  if (!nodeVersionOk()) throw new Error(`需要 Node.js 20 或更高版本，当前为 ${process.version}`);
}

function nodeDependenciesReady() {
  return existsSync(resolve(root, 'node_modules', '@playwright', 'mcp', 'cli.js')) &&
    existsSync(nodeMarker) && readFileSync(nodeMarker, 'utf8').trim() === hashFile(lockPath);
}

function ensureNodeDependencies() {
  if (nodeDependenciesReady()) return;
  console.log('正在安装 Node.js 依赖…');
  run(npmCommand, [...npmPrefixArgs, 'ci', '--no-audit', '--no-fund']);
  writeFileSync(nodeMarker, `${hashFile(lockPath)}\n`, 'utf8');
}

function ensurePythonEnvironment() {
  const python = findSystemPython();
  if (!python) throw new Error(`需要 Python ${requiredPythonVersion}，请安装该精确版本后重新运行`);
  if (existsSync(venvPython)) {
    const currentVenvVersion = pythonVersion(venvPython);
    if (currentVenvVersion !== `Python ${requiredPythonVersion}`) {
      throw new Error(
        `.venv 当前为 ${currentVenvVersion || '未知版本'}，需要 Python ${requiredPythonVersion}；` +
        '请删除现有 .venv 后重新运行 npm start',
      );
    }
  }
  if (!existsSync(venvPython)) {
    console.log(`正在创建 Python 虚拟环境（${python.version}）…`);
    run(python.command, [...python.prefix, '-m', 'venv', '.venv']);
  }
  const requirementsHash = hashFile(requirementsPath);
  if (!existsSync(requirementsMarker) || readFileSync(requirementsMarker, 'utf8').trim() !== requirementsHash) {
    console.log('Python 端无需安装第三方依赖。');
    writeFileSync(requirementsMarker, `${requirementsHash}\n`, 'utf8');
  }
}

async function ensureBrowser(browser) {
  if (!['chrome', 'firefox', 'webkit', 'msedge'].includes(browser)) {
    throw new Error(`不支持的浏览器：${browser}`);
  }
  if (!['firefox', 'webkit'].includes(browser)) return;
  const playwright = await import('playwright');
  const executable = playwright[browser].executablePath();
  if (existsSync(executable)) return;
  console.log(`正在安装 Playwright ${browser} 浏览器…`);
  run(process.execPath, [resolve(root, 'node_modules', 'playwright', 'cli.js'), 'install', browser]);
}

function ensureEnvFile() {
  if (existsSync(envPath)) return true;
  copyFileSync(envExamplePath, envPath);
  console.log('已创建 .env，请填写模型 API Key。');
  return false;
}

export async function ensureReady() {
  ensureNodeVersion();
  ensureNodeDependencies();
  ensurePythonEnvironment();
  const browser = selectedBrowser(parseEnvFile());
  await ensureBrowser(browser);
  const hadEnv = ensureEnvFile();
  return { browser, hadEnv };
}

async function doctor() {
  const env = parseEnvFile();
  console.log(`Node.js: ${process.version} ${nodeVersionOk() ? '✓' : '✗（需要 >=20）'}`);
  const python = findSystemPython();
  const venvVersion = existsSync(venvPython) ? pythonVersion(venvPython) : '';
  console.log(`Python: ${python?.version || `未找到 Python ${requiredPythonVersion}`} ${python ? '✓' : '✗'}`);
  console.log(`Node 依赖: ${nodeDependenciesReady() ? '✓' : '未安装或需要更新'}`);
  console.log(`Python 虚拟环境: ${venvVersion || '未创建'} ${venvVersion === `Python ${requiredPythonVersion}` ? '✓' : '✗'}`);
  console.log(`浏览器: ${selectedBrowser(env)}`);
  if (env.AGENTBOX_GMAIL_MCP === '1') {
    const command = env.AGENTBOX_GMAIL_MCP_COMMAND || 'gws';
    const probe = spawnSync(command, ['--version'], { encoding: 'utf8', windowsHide: true });
    console.log(`Gmail MCP: ${probe.error ? `✗（找不到命令 ${command}）` : '已启用，等待运行时验证授权'}`);
  } else {
    console.log('Gmail MCP: 未启用');
  }
  if (env.AGENTBOX_GITHUB_MCP === '1') {
    console.log(`GitHub MCP: ${env.AGENTBOX_GITHUB_TOKEN ? '已启用，Token 已配置' : '✗（缺少 AGENTBOX_GITHUB_TOKEN）'}`);
  } else {
    console.log('GitHub MCP: 未启用');
  }
  try {
    validateModelConfig();
    console.log('模型配置: ✓');
  } catch (error) {
    console.log(`模型配置: ✗（${error.message}）`);
  }
}

const isDirect = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isDirect) {
  try {
    if (process.argv.includes('--check')) await doctor();
    else {
      const { browser } = await ensureReady();
      console.log(`环境准备完成，浏览器：${browser}`);
    }
  } catch (error) {
    console.error(`初始化失败：${error.message}`);
    process.exitCode = 1;
  }
}
