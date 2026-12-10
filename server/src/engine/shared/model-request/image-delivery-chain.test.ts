import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { deflateSync } from 'node:zlib';
import { callLLM, estimateCurrentInput } from '../llm-bridge.js';
import { PublishedRequestHistory } from './published-history.js';
import { persistToolOutcome } from '../tool-media-store.js';
import type { ContextMessage, ProviderImage } from '../types.js';

// Real, distinct PNG pixels catch payload/identity swaps as well as missing images.
function pixel(id: string): string {
  const value = id.charCodeAt(0) - 65;
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    let crc = 0xffffffff;
    for (const byte of body) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    const length = Buffer.alloc(4), checksum = Buffer.alloc(4);
    length.writeUInt32BE(data.length); checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
    return Buffer.concat([length, body, checksum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(1, 0); header.writeUInt32BE(1, 4); header[8] = 8; header[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.from([0, value & 1 ? 255 : 0, value & 2 ? 255 : 0, 0, 255]))),
    chunk('IEND', Buffer.alloc(0))]).toString('base64');
}
function pixels(body: Record<string, any>): Array<{ identity: string; image: any }> {
  const output: Array<{ identity: string; image: any }> = [];
  const visit = (parts: any) => {
    if (!Array.isArray(parts)) return;
    parts.forEach((part, index) => {
      if (part.type === 'image_url' || part.type === 'image') output.push({ identity: parts[index - 1].text, image: part });
      if (part.type === 'tool_result') visit(part.content);
    });
  };
  body.messages.forEach((message: any) => visit(message.content));
  return output;
}

for (const protocol of ['openai', 'text', 'anthropic'] as const) {
  test(`${protocol}: ordinary tool continuations preserve the published prefix through late references and image reads`, async t => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'published-tools-'));
    t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
    await fs.writeFile(path.join(dataDir, 'providers.json'), JSON.stringify({ providers: [{ id: 'fixture',
      baseUrl: 'https://fixture.invalid/v1', protocol: protocol === 'anthropic' ? 'anthropic-messages' : 'openai-chat-completions' }] }));
    const messages: ContextMessage[] = [{ role: 'user', content: 'inspect' }];
    const params = { dataDir, fullModelKey: 'fixture:model', messages, requestHistory: new PublishedRequestHistory(),
      imageInput: { imageIds: [], limit: 3, requireAll: true, onOmission: () => {} },
      tools: protocol === 'text' ? undefined : [{ name: 'read_image', description: '', parameters: { type: 'object' } }] };
    const bodies: any[] = [];
    t.mock.method(globalThis, 'fetch', async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify(protocol === 'anthropic'
        ? { content: [{ type: 'text', text: 'seen' }], stop_reason: 'end_turn' }
        : { choices: [{ message: { content: 'seen' }, finish_reason: 'stop' }] }));
    });
    for (const id of ['A', 'B', 'C', 'D']) {
      messages.push({ role: 'assistant', content: '', toolCalls: [{ id, name: 'read_image', arguments: '{}' }] });
      const outcome = await persistToolOutcome(dataDir, { ok: true, result: id, inlineImages: [{ mimeType: 'image/png', data: pixel(id) }] });
      messages.push({ role: 'tool', toolCallId: id, content: id, toolImages: outcome.toolImages });
      if (id === 'B') messages.push({ role: 'user', origin: 'framework', placement: 'before-human', content: 'new evidence' });
      await callLLM(params);
    }
    for (const index of [1, 2]) {
      const previous = bodies[index - 1].messages;
      assert.deepEqual(bodies[index].messages.slice(0, previous.length), previous);
      assert.equal(pixels(bodies[index]).length, index + 1);
    }
    const last = pixels(bodies[3]);
    assert.ok(last.length <= 3);
    assert.ok(last.some(item => item.identity.includes('"tool_call_id":"D"')));
    assert.ok(JSON.stringify(bodies[3]).includes('new evidence'));
  });
}

for (const protocol of ['openai', 'text', 'anthropic'] as const) {
  test(`${protocol}: sends four labeled tool images in one request and surfaces a limit rejection once`, async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'image-delivery-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    await fs.writeFile(path.join(root, 'providers.json'), JSON.stringify({ providers: [{ id: 'fixture',
      baseUrl: `https://image-delivery.invalid/${protocol}`, protocol: protocol === 'anthropic' ? 'anthropic-messages' : 'openai-chat-completions',
      modelCapabilities: { model: { vision: { status: 'supported', checkedAt: 'fixture' } } },
    }] }));
    const calls = ['A', 'B', 'C', 'D'].map(id => ({ id, name: 'read_image', arguments: JSON.stringify({ filePath: `${id}.png` }) }));
    const messages: ContextMessage[] = [{ role: 'user', content: 'Inspect all four; keep file identities.' },
      { role: 'assistant', content: '', toolCalls: calls }];
    for (const call of calls) {
      const outcome = await persistToolOutcome(root, { ok: true, result: `Read ${call.id}.png`,
        inlineImages: [{ mimeType: 'image/png', data: pixel(call.id) }] });
      messages.push({ role: 'tool', toolCallId: call.id, content: outcome.result, toolImages: outcome.toolImages });
    }
    const archived = JSON.stringify(messages);
    let requests = 0;
    const reply = (content: string) => new Response(JSON.stringify(protocol === 'anthropic'
      ? { content: [{ type: 'text', text: content }], stop_reason: 'end_turn' }
      : { choices: [{ message: { content }, finish_reason: 'stop' }] }));
    t.mock.method(globalThis, 'fetch', async (_url, init) => {
      requests++;
      const body = JSON.parse(String(init?.body));
      const images = pixels(body);
      assert.equal(images.length, 4);
      images.forEach(({ identity, image }, index) => {
        const id = calls[index].id;
        assert.match(identity, new RegExp(`"tool_call_id":"${id}"`));
        assert.match(identity, new RegExp(`"source":"${id}.png"`));
        assert.ok(identity.includes(`"name":"${id}.png"`));
        assert.match(identity, /image_id.*紧随其后/);
        assert.match(identity, /向用户描述图片时，请原样使用 name（含扩展名）/);
        assert.equal(image.type === 'image' ? image.source.data : image.image_url.url,
          image.type === 'image' ? pixel(id) : `data:image/png;base64,${pixel(id)}`);
      });
      assert.ok(body.tools?.length || protocol === 'text');
      if (requests > 1) return new Response(JSON.stringify({ error: { message: 'A maximum of 2 images is allowed' } }), { status: 400 });
      return reply('all four pixels received');
    });
    const params = { dataDir: root, fullModelKey: 'fixture:model', messages,
      tools: protocol === 'text' ? undefined : [{ name: 'read_image', description: 'Read', parameters: { type: 'object' } }] };
    assert.match((await callLLM(params)).content, /all four pixels/);
    assert.equal(requests, 1);
    await assert.rejects(callLLM(params), /图片输入超过限制/);
    assert.equal(requests, 2);
    assert.equal(JSON.stringify(messages), archived);
    assert.doesNotMatch(archived, /base64|iVBOR/);
  });
}

test('a provider lowering the image limit preserves the required attachment and publishes the accepted retry', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tool-prefix-limit-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  await fs.writeFile(path.join(dataDir, 'providers.json'), JSON.stringify({ providers: [{ id: 'fixture', baseUrl: 'https://fixture.invalid' }] }));
  const messages: ContextMessage[] = [{ role: 'user', content: 'Compare with A', images: [
    { id: 'required', name: 'A.png', mimeType: 'image/png', dataUrl: 'data:image/png;base64,' + pixel('A') },
  ] }];
  const params = { dataDir, fullModelKey: 'fixture:model', messages, requestHistory: new PublishedRequestHistory(),
    imageInput: { imageIds: ['required'], limit: 3, requireAll: true, onOmission: () => assert.fail('lost required image') } };
  const bodies: any[] = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    bodies.push(body);
    if (pixels(body).length > 2) return new Response(JSON.stringify({ error: { message: 'A maximum of 2 images is allowed' } }), { status: 400 });
    return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }));
  });
  for (const id of ['B', 'C']) {
    const outcome = await persistToolOutcome(dataDir, { ok: true, result: id, inlineImages: [{ mimeType: 'image/png', data: pixel(id) }] });
    messages.push({ role: 'assistant', content: '', toolCalls: [{ id, name: 'read_image', arguments: '{}' }] },
      { role: 'tool', toolCallId: id, content: id, toolImages: outcome.toolImages });
    await callLLM(params);
  }
  assert.equal(params.imageInput.limit, 2);
  assert.deepEqual(bodies.map(body => pixels(body).length), [2, 3, 2]);
  assert.deepEqual(pixels(bodies[2]).map(item => item.image.image_url.url), ['A', 'C'].map(id => 'data:image/png;base64,' + pixel(id)));
  messages.push({ role: 'assistant', content: 'record result' });
  await callLLM(params);
  assert.deepEqual(bodies[3].messages.slice(0, bodies[2].messages.length), bodies[2].messages);
});

test('only a successful send fixes placement, and editing an old tool result invalidates the projection', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tool-prefix-commit-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  await fs.writeFile(path.join(dataDir, 'providers.json'), JSON.stringify({ providers: [{ id: 'fixture', baseUrl: 'https://fixture.invalid' }] }));
  const messages: ContextMessage[] = [{ role: 'user', origin: 'human', content: 'inspect this' }];
  const params = { dataDir, fullModelKey: 'fixture:model', messages, requestHistory: new PublishedRequestHistory(),
    tools: [{ name: 'status', description: '', parameters: { type: 'object' } }] };
  const bodies: any[] = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    bodies.push(JSON.parse(String(init?.body)).messages);
    if (bodies.length === 1) return new Response('fixture rejection', { status: 400 });
    return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }));
  });
  await estimateCurrentInput(params);
  await assert.rejects(callLLM(params));
  messages.push({ role: 'user', origin: 'framework', placement: 'before-human', content: 'early reference' });
  await callLLM(params);
  assert.deepEqual(bodies[1].map((m: { content: string }) => m.content), ['early reference', 'inspect this']);
  messages.push({ role: 'user', origin: 'framework', placement: 'before-human', content: 'late reference' },
    { role: 'assistant', content: '', toolCalls: [{ id: 'handle', name: 'status', arguments: '{"runId":"42"}' }] },
    { role: 'tool', toolCallId: 'handle', toolOk: false, content: 'unknown outcome' });
  await callLLM(params);
  assert.deepEqual(bodies[2].slice(0, 2), bodies[1]);
  assert.equal(bodies[2].at(-1).content, 'Error: unknown outcome');
  messages.at(-1)!.content = 'corrected failure';
  await callLLM(params);
  assert.equal(bodies[3].at(-1).content, 'Error: corrected failure');
  assert.equal(bodies[3].at(-1).tool_call_id, 'handle');
  assert.ok(!JSON.stringify(bodies[3]).includes('unknown outcome'));
});

test('Monsoon prioritizes current attachments and read_image pixels despite a legacy image rejection', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'image-delivery-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const model = 'deepseek-v4.1-flash';
  await fs.writeFile(path.join(dataDir, 'providers.json'), JSON.stringify({ providers: [{
    id: 'fixture', providerType: 'openai-compatible', baseUrl: 'http://127.0.0.1:11223/v1', models: [model],
    modelCapabilities: { [model]: { vision: { status: 'unsupported', checkedAt: 'legacy-fixture' } } },
  }] }));
  const attachment = (id: string, sample: string): ProviderImage => ({
    id, name: `${id}.png`, mimeType: 'image/png', dataUrl: `data:image/png;base64,${pixel(sample)}`,
  });
  const outcome = await persistToolOutcome(dataDir, { ok: true, result: 'Read B.png',
    inlineImages: [{ mimeType: 'image/png', data: pixel('B') }] });
  const messages: ContextMessage[] = [
    { role: 'user', content: 'Earlier images', images: [attachment('old-a', 'C'), attachment('old-b', 'D')] },
    { role: 'assistant', content: 'Earlier answer' },
    { role: 'user', content: 'Compare with B.png', images: [attachment('current', 'A')] },
    { role: 'assistant', content: '', toolCalls: [{ id: 'read', name: 'read_image', arguments: '{"filePath":"B.png"}' }] },
    { role: 'tool', toolCallId: 'read', content: outcome.result, toolImages: outcome.toolImages },
  ];
  const original = structuredClone(messages);
  const fetch = t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const images = pixels(JSON.parse(String(init?.body)));
    assert.deepEqual(images.map(item => item.image.image_url.url), [
      `data:image/png;base64,${pixel('A')}`, `data:image/png;base64,${pixel('B')}`,
    ]);
    return new Response(JSON.stringify({ choices: [{ message: { content: 'compared' }, finish_reason: 'stop' }] }));
  });
  const result = await callLLM({ dataDir, fullModelKey: `fixture:${model}`, messages,
    tools: [{ name: 'read_image', description: 'Read', parameters: { type: 'object' } }],
    imageInput: { imageIds: ['current'], limit: 2, requireAll: true, onOmission: () => assert.fail('current image omitted') },
  });
  assert.equal(result.content, 'compared');
  assert.equal(fetch.mock.callCount(), 1);
  assert.deepEqual(messages, original);
});
