import { spawn } from 'node:child_process';
import { ensureReady } from './setup.js';
import { root, selectedBrowser, validateModelConfig, venvPython } from './runtime.js';

try {
  const { browser, hadEnv } = await ensureReady();
  if (!hadEnv) throw new Error('请编辑刚刚生成的 .env，填写 API Key 后再次运行 npm start');
  const provider = validateModelConfig();
  console.log(`正在启动 agentbox（${provider} / ${browser}）…`);

  const child = spawn(venvPython, ['app.py'], {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, AGENTBOX_BROWSER: selectedBrowser() },
  });
  child.on('error', error => {
    console.error(`启动失败：${error.message}`);
    process.exitCode = 1;
  });
  child.on('exit', (code, signal) => {
    if (signal) console.log(`agentbox 已停止（${signal}）`);
    process.exitCode = code ?? (signal ? 1 : 0);
  });
} catch (error) {
  console.error(`启动失败：${error.message}`);
  process.exitCode = 1;
}
