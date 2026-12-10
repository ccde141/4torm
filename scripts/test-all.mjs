import { spawnSync } from 'node:child_process';

for (const args of [['test'], ['run', 'test:server']]) {
  const result = spawnSync(process.execPath, [process.env.npm_execpath, ...args], { stdio: 'inherit' });
  if (result.error) console.error(result.error.message);
  if (result.status !== 0) process.exitCode = result.status ?? 1;
}
