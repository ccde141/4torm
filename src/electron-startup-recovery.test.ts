import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const main = fs.readFileSync('electron/main.cjs', 'utf8');

test('Electron 启动服务不再通过 shell npx 创建难以回收的子进程树', () => {
  assert.equal(main.includes("spawn('npx'"), false);
  assert.equal(main.includes('shell: false'), true);
  assert.match(main, /\['--import', tsxLoader, 'src\/index\.ts'\]/);
  assert.match(main, /stdio: \['inherit', 'inherit', 'inherit', 'ipc'\]/);
});
test('旧单实例被再次唤醒时先恢复后端再聚焦窗口', () => {
  const handler = main.slice(main.indexOf("app.on('second-instance'"), main.indexOf('app.whenReady()'));
  assert.equal(handler.includes('ensureServerReady()'), true);
  assert.equal(handler.includes('webContents.reload()'), true);
  assert.ok(handler.indexOf('ensureServerReady()') < handler.indexOf('focusMainWindow()'));
});

test('托管后端意外退出时恢复服务，应用退出时停止恢复', () => {
  const exit = main.slice(main.indexOf("child.once('exit'"), main.indexOf('async function ensureServerReady'));
  const quitting = main.slice(main.indexOf("app.on('before-quit'"));
  assert.match(exit, /serverProc = null;[\s\S]*retireDesktopBrowserBridge\(\)\.then\(\(\) => serverRecovery\.handleExit\(\)\)/);
  assert.match(quitting, /serverRecovery\.stop\(\)/);
});
