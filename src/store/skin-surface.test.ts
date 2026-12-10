import assert from 'node:assert/strict';
import test from 'node:test';
import type { SkinTextureConfig } from './skin';
import { getSkinBackgroundMode, hasSkinWallpaper, selectSkinBackground } from './skin-surface';

const saved: SkinTextureConfig = {
  layers: ['grid', 'custom', 'video'],
  customImage: '/api/storage/file?path=skin-textures%2Fwallpaper.png',
  customPath: 'skin-textures/wallpaper.png',
  opacity: .64, blur: 4, blend: 'soft-light', size: 'contain',
  video: { id: 'background-ab123.webm', opacity: .55, fit: 'cover' },
};

test('configured media selection prioritizes the video flag even without a playable file', () => {
  assert.equal(getSkinBackgroundMode(saved), 'video');
  assert.equal(getSkinBackgroundMode({ ...saved, video: { ...saved.video!, id: 'invalid.mp4' } }), 'video');
  assert.equal(getSkinBackgroundMode({ ...saved, layers: ['grid', 'video'], video: undefined }), 'video');
  assert.equal(getSkinBackgroundMode({ ...saved, layers: ['custom'], customImage: undefined }), 'image');
  assert.equal(getSkinBackgroundMode({ ...saved, layers: ['grid'] }), 'atmosphere');
  assert.equal(getSkinBackgroundMode(undefined), 'atmosphere');
});

test('only enabled media with real references hides the native atmosphere', () => {
  assert.equal(hasSkinWallpaper(saved), true);
  assert.equal(hasSkinWallpaper({ ...saved, layers: ['custom'] }), true);
  assert.equal(hasSkinWallpaper({ ...saved, layers: ['grid', 'video'], video: { ...saved.video!, id: 'bad.mp4' } }), false);
  assert.equal(hasSkinWallpaper({ ...saved, layers: ['grid', 'custom'], customImage: '' }), false);
  assert.equal(hasSkinWallpaper({ ...saved, layers: ['grid'] }), false);
  assert.equal(hasSkinWallpaper(undefined), false);
});

test('switching primary mode preserves media references, display settings, and grid', () => {
  const atmosphere = selectSkinBackground(saved, 'atmosphere');
  const picture = selectSkinBackground(atmosphere, 'image');
  const video = selectSkinBackground(picture, 'video');
  assert.deepEqual(atmosphere, { ...saved, layers: ['grid'] });
  assert.deepEqual(picture, { ...saved, layers: ['grid', 'custom'] });
  assert.deepEqual(video, { ...saved, layers: ['grid', 'video'] });
  assert.deepEqual(saved.layers, ['grid', 'custom', 'video']);
});

test('activating an image on a fully transparent layer restores the default opacity', () => {
  const invisible = { ...saved, opacity: 0 };
  assert.equal(selectSkinBackground(invisible, 'image').opacity, .5);
  assert.equal(selectSkinBackground(invisible, 'video').opacity, 0);
  assert.equal(selectSkinBackground(invisible, 'atmosphere').opacity, 0);
});
