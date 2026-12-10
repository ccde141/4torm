import assert from 'node:assert/strict';
import test from 'node:test';
import { isProviderContextOverflow, providerHttpError, providerImageCountLimit, providerResponseError } from './provider-request-error.js';

test('only explicit context-capacity diagnostics authorize overflow recovery', () => {
  for (const error of [
    { code: 'context_length_exceeded', message: 'bad' },
    { message: "This model's maximum context length is 32768 tokens" },
    { type: 'invalid_request_error', message: 'prompt is too long: 32790 tokens > 32768 maximum' },
  ]) assert.equal(isProviderContextOverflow(providerHttpError(400, JSON.stringify({ error }))), true);
  for (const message of ['unsupported temperature', 'invalid tools', 'invalid reasoning level',
    'quota exceeded', 'max_tokens exceeds output limit']) {
    assert.equal(isProviderContextOverflow(providerHttpError(422, JSON.stringify({ error: { message } }))), false);
  }
  assert.equal(isProviderContextOverflow(providerHttpError(500,
    JSON.stringify({ error: { code: 'context_length_exceeded' } }))), false);
});

test('error packets inside successful stream responses retain typed diagnostics and sanitize keys', () => {
  const error = providerResponseError({ error: { code: 'context_length_exceeded',
    message: 'prompt is too long; Bearer abc-secret sk-123456789abcdef' } });
  assert.equal(isProviderContextOverflow(error), true);
  assert.doesNotMatch(error!.message, /abc-secret|123456789abcdef/);
  assert.equal(providerResponseError({ choices: [{ delta: { content: 'ok' } }] }), null);
});

test('image capacity failures are distinguished from unsupported, malformed and ordinary failures', () => {
  for (const message of ['too many images', 'maximum number of images is 3', 'image size exceeds maximum size',
    '图片数量超过上限，最多 3 张']) {
    const error = providerHttpError(400, JSON.stringify({ error: { message } }));
    assert.equal(error.data.code, 'MODEL_IMAGE_LIMIT_EXCEEDED', message);
  }
  for (const code of ['too_many_images', 'image_count_exceeded', 'image_size_exceeded']) {
    assert.equal(providerHttpError(422, JSON.stringify({ error: { code } })).data.code, 'MODEL_IMAGE_LIMIT_EXCEEDED');
  }
  for (const message of ['invalid image data', 'unsupported image format', 'unsupported image encoding']) {
    assert.equal(providerHttpError(400, JSON.stringify({ error: { message } })).data.code, 'MODEL_REQUEST_REJECTED');
  }
  for (const message of ['images are not supported', 'This model does not support multimodal requests.',
    '此模型不支持图片输入']) {
    assert.equal(providerHttpError(422, JSON.stringify({ error: { message } })).data.code, 'MODEL_IMAGE_INPUT_UNSUPPORTED');
  }
  assert.equal(providerHttpError(500, JSON.stringify({ error: { message: 'too many images' } })).data.code, 'MODEL_PROVIDER_HTTP_500');
  assert.equal(isProviderContextOverflow(providerHttpError(400, JSON.stringify({ error: {
    message: 'image inputs exceed maximum context length',
  } }))), true);
});

test('image-count rejections expose the stated maximum, not the number of submitted images', () => {
  for (const [message, expected] of [
    ['At most 4 images are allowed.', 4],
    ['A maximum of 2 images is allowed.', 2],
    ['Max images per prompt: 16.', 16],
    ['Image count limit is 6.', 6],
    ['Exceeded maximum number of images (50) allowed in the request.', 50],
    ['Request contains 51 images, exceeding the maximum of 50 allowed per request.', 50],
    ['图片数量超过上限，最多 3 张', 3],
    ['图片输入数量上限为 4 张', 4],
    ['At most 0 images are allowed.', 0],
  ] as const) {
    for (const status of [400, 413, 422]) {
      const error = providerHttpError(status, JSON.stringify({ error: { message } }));
      assert.deepEqual(error.data.details, { maximumImageCount: expected }, message);
      assert.equal(providerImageCountLimit(error), expected, message);
    }
  }
  assert.equal(providerImageCountLimit(providerHttpError(400, 'A maximum of 2 images is allowed.')), 2);
});

test('byte limits, ambiguous counts and unrelated HTTP failures provide no image-count recovery hint', () => {
  for (const message of [
    'Request Entity Too Large', 'Too many images were attached (16 total).',
    'Image size exceeds maximum size of 2 MB', 'Maximum images: 4 MiB',
    'Image count limit: 4 pixels', 'Image count limit: 4.5',
    'Too many images. At most 2 images. A maximum of 4 images per request.',
  ]) assert.equal(providerImageCountLimit(providerHttpError(413, message)), undefined, message);

  const providerCode = { error: { code: 'image_too_large', message: 'At most 4 images, each maximum of 2 MB' } };
  assert.equal(providerImageCountLimit(providerHttpError(400, JSON.stringify(providerCode))), undefined);
  assert.equal(providerImageCountLimit(providerHttpError(500, 'At most 4 images are allowed.')), undefined);
  assert.equal(providerImageCountLimit(providerHttpError(400, 'Invalid image format. At most 4 images.')), undefined);
});
