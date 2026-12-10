import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createCycloneFeature } from '../api/factory.js';
import { workshopDir } from '../infrastructure/workshop-store.js';

for (const kind of ['seat', 'room'] as const) {
  test(`workshop removal waits for an in-flight ${kind} creation before removing the entire directory`, async t => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-cyclone-delete-race-'));
    const feature = createCycloneFeature({ dataDir });
    t.after(async () => { await feature.shutdown(); await fs.rm(dataDir, { recursive: true, force: true }); });
    const workshop = await feature.workshops.create({ title: '结构锁测试' });
    const directory = workshopDir(dataDir, workshop.id);
    const target = path.join(directory, `${kind}s`);
    const entered = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const mkdir = fs.mkdir;
    let blocked = false;
    t.mock.method(fs, 'mkdir', async (...args: Parameters<typeof fs.mkdir>) => {
      if (!blocked && path.resolve(String(args[0])) === path.resolve(target)) {
        blocked = true;
        entered.resolve();
        await resume.promise;
      }
      return mkdir(...args);
    });

    const creation = kind === 'seat'
      ? feature.workshops.addSeat({ workshopId: workshop.id, agentId: 'agent', title: '后续工位' })
      : feature.rooms.create({ workshopId: workshop.id, title: '后续群聊' });
    await entered.promise;
    const removal = feature.workshops.remove(workshop.id);
    try {
      assert.equal(await Promise.race([removal.then(() => 'removed'), delay(100, 'waiting')]), 'waiting');
    } finally {
      resume.resolve();
      await Promise.allSettled([creation, removal]);
    }
    await creation;
    await removal;
    await assert.rejects(fs.stat(directory), { code: 'ENOENT' });
  });
}
