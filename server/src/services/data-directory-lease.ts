import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';

/** Hold exclusive ownership of a canonical data directory until this process exits. */
export async function claimDataDirectory(dataDir: string): Promise<void> {
  const directory = canonicalPath(path.resolve(dataDir));
  const key = process.platform === 'win32' ? directory.toLowerCase() : directory;
  const name = `4torm-data-${createHash('sha256').update(key).digest('hex')}`;
  if (process.platform !== 'win32' && process.platform !== 'linux') {
    claimWithProcessMarker(name, directory);
    return;
  }

  // Windows pipes and Linux abstract sockets are released by the kernel even after a forced exit.
  const endpoint = process.platform === 'win32' ? `\\\\.\\pipe\\${name}` : `\0${name}`;
  const lease = createServer(socket => socket.destroy());
  await new Promise<void>((resolve, reject) => {
    lease.once('error', reject);
    lease.listen({ path: endpoint, exclusive: true }, () => {
      lease.off('error', reject);
      resolve();
    });
  }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'EADDRINUSE') throw directoryInUse(directory, error);
    throw error;
  });
  lease.unref();
}

function canonicalPath(directory: string): string {
  try { return fs.realpathSync.native(directory); }
  catch (error) {
    const parent = path.dirname(directory);
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || parent === directory) throw error;
    return path.join(canonicalPath(parent), path.basename(directory));
  }
}

function directoryInUse(directory: string, cause?: unknown): Error {
  return new Error(`DATA_DIRECTORY_IN_USE: 数据目录已由其他 4torm 后端使用（${directory}）`, { cause });
}

function claimWithProcessMarker(name: string, directory: string): void {
  // Publish a unique marker before scanning. Concurrent attempts may both reject, but cannot both win.
  const claims = path.join('/tmp', name);
  fs.mkdirSync(claims, { recursive: true, mode: 0o755 });
  const marker = `${process.pid}-${randomUUID()}`;
  const ownClaim = path.join(claims, marker);
  fs.mkdirSync(ownClaim);
  const release = () => fs.rmdirSync(ownClaim);
  try {
    for (const candidate of fs.readdirSync(claims)) {
      const owner = /^(\d+)-[0-9a-f-]{36}$/i.exec(candidate);
      if (!owner || candidate === marker) continue;
      try { process.kill(Number(owner[1]), 0); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ESRCH') continue; }
      throw directoryInUse(directory);
    }
  } catch (error) {
    release();
    throw error;
  }
  process.once('exit', release);
}
