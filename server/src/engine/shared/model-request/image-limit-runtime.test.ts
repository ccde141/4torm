import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { callLLM } from '../llm-bridge.js';
import { FrameworkError } from '../framework-error.js';
import { estimateRequestInput, observeModelRequests, type ModelRequestUsageEvent } from '../model-request-usage.js';
import type { ContextMessage, ProviderImage } from '../types.js';
import { MAX_MESSAGE_IMAGES } from '../../../shared/monsoon-attachments.js';
import type { ModelImageOmission } from './image-input.js';

async function fixture(t: test.TestContext, protocol = 'openai-chat-completions') {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), '4torm-image-runtime-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  await fs.writeFile(path.join(dataDir, 'providers.json'), JSON.stringify({ providers: [{
    id: 'fixture', baseUrl: 'https://image-runtime.invalid/v1', protocol,
  }] }));
  const images: ProviderImage[] = Array.from({ length: 4 }, (_, index) => ({
    id: 'image-' + index, name: `样图 ${index}.PNG`, mimeType: 'image/png',
    dataUrl: 'data:image/png;base64,' + Buffer.from('fixture-' + index).toString('base64'),
  }));
  const messages: ContextMessage[] = [{ role: 'user', content: 'Inspect these four pictures.', images }];
  return { dataDir, fullModelKey: 'fixture:model', messages };
}

function sse(events: unknown[]): Response {
  return new Response(events.map(event => 'data: '
    + (event === '[DONE]' ? event : JSON.stringify(event)) + '\n\n').join(''),
  { headers: { 'content-type': 'text/event-stream' } });
}

for (const protocol of ['openai-chat-completions', 'anthropic-messages'] as const) {
  test(protocol + ' streams a single request with all four large image/header pairs and the original context', async t => {
    const params = await fixture(t, protocol);
    const history = 'Earlier task details. ' + 'a'.repeat(240_000);
    const userMessage = params.messages[0];
    params.messages.unshift({ role: 'user', content: history }, { role: 'assistant', content: 'Earlier decision.' });
    for (const [index, image] of userMessage.images!.entries()) {
      image.dataUrl = 'data:image/png;base64,' + Buffer.alloc(4 * 1024 * 1024, index + 1).toString('base64');
    }
    const chunks: string[] = [];
    const reasoning: string[] = [];
    const events: ModelRequestUsageEvent[] = [];
    let calls = 0;
    t.mock.method(globalThis, 'fetch', async (_url, init) => {
      calls++;
      const serialized = String(init?.body);
      const body = JSON.parse(serialized);
      assert.equal(body.stream, true);
      assert.ok(serialized.length > 16 * 1024 * 1024);
      assert.equal(estimateRequestInput(body).images, 4);
      assert.ok(body.messages.some((message: { content: unknown }) => typeof message.content === 'string'
        ? message.content === history : JSON.stringify(message.content).includes(history)));
      const [request, ...parts] = body.messages.at(-1).content;
      assert.equal(request.text, userMessage.content);
      assert.deepEqual(parts.map((part: { type: string }) => part.type), userMessage.images!.flatMap(() =>
        ['text', protocol === 'anthropic-messages' ? 'image' : 'image_url']));
      for (const [index, image] of userMessage.images!.entries()) {
        assert.ok(parts[index * 2].text.includes(JSON.stringify({ name: image.name, image_id: image.id })));
        assert.match(parts[index * 2].text, /向用户描述图片时，请原样使用 name（含扩展名）/);
        const bytes = parts[index * 2 + 1];
        assert.equal(protocol === 'anthropic-messages' ? bytes.source.data : bytes.image_url.url,
          protocol === 'anthropic-messages' ? image.dataUrl.split(',')[1] : image.dataUrl);
      }
      return protocol === 'anthropic-messages' ? sse([
        { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'comparing' } },
        { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'four findings' } },
        { type: 'message_delta', delta: { stop_reason: 'end_turn' } }, { type: 'message_stop' },
      ]) : sse([
        { choices: [{ delta: { reasoning_content: 'comparing' } }] },
        { choices: [{ delta: { content: 'four findings' }, finish_reason: 'stop' }] }, '[DONE]',
      ]);
    });
    const result = await observeModelRequests(event => events.push(event), () => callLLM({
      ...params, onChunk: chunk => chunks.push(chunk), onReasoning: chunk => reasoning.push(chunk),
    }));
    assert.equal(calls, 1);
    assert.equal(result.content, 'four findings');
    assert.deepEqual(chunks, ['four findings']);
    assert.deepEqual(reasoning, ['comparing']);
    const finished = events.filter(event => event.request.state === 'completed');
    assert.equal(finished.length, 1);
    assert.equal(finished[0].request.imageCount, 4);
  });
}

for (const { status, message, code } of [
  { status: 400, message: 'at most 2 images allowed', code: 'MODEL_IMAGE_LIMIT_EXCEEDED' },
  { status: 413, message: 'request entity too large', code: 'MODEL_PROVIDER_HTTP_413' },
]) {
  test('image request returns ' + code + ' without sending fewer images or retrying', async t => {
    const params = await fixture(t);
    const sent: number[] = [];
    t.mock.method(globalThis, 'fetch', async (_url, init) => {
      sent.push(estimateRequestInput(JSON.parse(String(init?.body))).images);
      return new Response(JSON.stringify({ error: { message } }), { status });
    });
    await assert.rejects(callLLM({ ...params, onChunk: () => assert.fail('unexpected provider output') }),
      (error: unknown) => error instanceof FrameworkError && error.data.code === code);
    assert.deepEqual(sent, [4]);
  });
}

for (const partial of ['content', 'reasoning_content'] as const) {
  test('image rejection after ' + partial + ' preserves the streamed output and terminates', async t => {
    const params = await fixture(t);
    let calls = 0;
    const chunks: string[] = [];
    t.mock.method(globalThis, 'fetch', async () => {
      calls++;
      return sse([
        { choices: [{ delta: { [partial]: 'partial' } }] },
        { error: { message: 'too many images' } },
      ]);
    });
    const append = (chunk: string) => chunks.push(chunk);
    await assert.rejects(callLLM({ ...params, onChunk: append, onReasoning: append }),
      /图片输入超过限制/);
    assert.equal(calls, 1);
    assert.deepEqual(chunks, ['partial']);
  });
}

for (const mode of ['full', 'partial', 'required', 'stream-error'] as const) {
  test(`Monsoon image group stays ordered and ${mode} reports only confirmed image omissions`, async t => {
    const params = await fixture(t);
    const current = params.messages[0];
    const older = { ...current.images![0], id: 'old-image', name: 'old.png' };
    current.images = Array.from({ length: MAX_MESSAGE_IMAGES }, (_, index) => ({
      ...older, id: `current-${index + 1}`, name: `${index + 1}.png`,
    }));
    params.messages.unshift({ role: 'user', content: 'Earlier notes', images: [older] });
    const archived = structuredClone(params.messages);
    const omissions: ModelImageOmission[] = [];
    const requests: number[] = [];
    const imageInput = { imageIds: current.images.map(image => image.id), limit: MAX_MESSAGE_IMAGES,
      requireAll: mode === 'required', onOmission: (value: ModelImageOmission) => omissions.push(value) };
    t.mock.method(globalThis, 'fetch', async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      const count = estimateRequestInput(body).images;
      requests.push(count);
      assert.equal(body.messages[0].content, 'Earlier notes');
      const parts = body.messages[1].content;
      assert.equal(parts.length, 1 + count * 2);
      for (let index = 0; index < count; index++) {
        assert.match(parts[1 + index * 2].text, new RegExp(`"image_id":"current-${index + 1}"`));
        assert.equal(parts[2 + index * 2].type, 'image_url');
      }
      if (count === MAX_MESSAGE_IMAGES && mode !== 'full') {
        const error = { error: { message: 'at most 4 images allowed' } };
        return mode === 'stream-error' ? sse([error]) : new Response(JSON.stringify(error), { status: 400 });
      }
      return sse([{ choices: [{ delta: { content: 'findings' }, finish_reason: 'stop' }] }, '[DONE]']);
    });
    const run = callLLM({ ...params, imageInput, onChunk: () => {} });
    if (mode === 'required' || mode === 'stream-error') {
      await assert.rejects(run, (error: unknown) => error instanceof FrameworkError
        && error.data.code === (mode === 'required' ? 'MODEL_REQUIRED_IMAGES_NOT_SENT' : 'MODEL_IMAGE_LIMIT_EXCEEDED'));
    } else assert.equal((await run).content, 'findings');
    assert.deepEqual(requests, mode === 'partial' ? [16, 4] : [16]);
    assert.deepEqual(omissions, mode === 'partial' ? [{ included: 4, omitted: 12 }]
      : mode === 'required' ? [{ included: 0, omitted: 16 }] : []);
    assert.deepEqual(params.messages, archived);
  });
}
