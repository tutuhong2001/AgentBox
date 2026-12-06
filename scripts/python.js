import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { root, venvPython } from './runtime.js';

if (!existsSync(venvPython)) {
  console.error('Python 虚拟环境尚未创建，请先运行 npm run setup。');
  process.exit(1);
}

const result = spawnSync(venvPython, process.argv.slice(2), {
  cwd: root,
  stdio: 'inherit',
  shell: false,
});
if (result.error) {
  console.error(result.error.message);
  process.exit(1);
}
process.exit(result.status ?? 1);
