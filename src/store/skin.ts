/**
 * 皮肤配置 store — 持久化路径：data/skin-config.json
 */

import { buildTextureBackground, gridBackgroundUrl, getTextureDefaults, type TextureLayer } from '../utils/skin-textures';
import { backendUrl } from '../lib/backend-client';
import { darkenColor, toRgba, onAccentColor, readJson, uploadBinary, deleteFile, fileUrl } from './skin-helpers';
import { persistSkinConfig } from './skin-persistence';
import { DEFAULT_GRID_OPACITY, DEFAULT_SKIN, DEFAULT_TEXTURE, normalizeGridOpacity, normalizeSkinConfig } from './skin-config';
import { selectSkinBackground, type PrimarySurfaceMode } from './skin-surface';
import type { VideoBackgroundParams } from './skin-video-config';
import {
  CONTOUR_DEFAULTS,
  CONTOUR_RECOMMENDED,
  WIND_DEFAULTS,
  WIND_RECOMMENDED,
  DEFAULT_BACKGROUND,
  type BackgroundType,
  type ContourParams,
  type WindParams,
  type SkinBackgroundConfig,
} from './skin-background';
import { DEFAULT_BADGE, type SkinBadgeConfig } from './skin-badge';

export type { BackgroundType, ContourParams, WindParams, SkinBackgroundConfig, SkinBadgeConfig };
export { CONTOUR_DEFAULTS, CONTOUR_RECOMMENDED, WIND_DEFAULTS, WIND_RECOMMENDED, DEFAULT_BACKGROUND, DEFAULT_BADGE };

export type { TextureLayer };
export type { PrimarySurfaceMode } from './skin-surface';
export type TextureBlend = 'normal' | 'overlay' | 'soft-light' | 'screen' | 'multiply';
export type TextureSize = 'cover' | 'contain' | 'repeat';

export interface SkinTextureConfig {
  /** 启用的底纹图层（多选，可共存；空数组 = 关闭）。网格恒叠在自定义图之上 */
  layers: TextureLayer[];
  /** 透明度 0-1 */
  opacity: number;
  /** 细线网格独立不透明度，0–1，缺省 0.18。 */
  gridOpacity?: number;
  /** 模糊（px） */
  blur: number;
  /** 混合模式 */
  blend: TextureBlend;
  /** 图片尺寸模式（仅 type='custom' 使用，缺省 'cover'） */
  size?: TextureSize;
  /**
   * 自定义图片引用（仅 type='custom' 使用）。
   * 新数据：版本化读取 URL（/api/storage/file?...&v=ts）。
   * 旧数据：base64 data URL（兼容保留，仍可直接渲染）。
   */
  customImage?: string;
  /** 自定义图片在 data 目录下的存储路径（清除时据此删文件；旧 base64 数据无此字段） */
  customPath?: string;
  /** 独立于网格、图片和动态线条的视频底纹 */
  video?: VideoBackgroundParams;
}

export interface SkinConfig {
  /** 主色（强调色）— 控制 --color-accent 系列 */
  primaryColor: string;
  /** Default atmosphere rails: 0..2 multiplier; moving highlights are independent. */
  atmosphereLineOpacity?: number;
  /** Legacy configuration field, retained for round-trip compatibility only. */
  secondaryColor?: string;
  /** 底纹（可选，缺省 = none） */
  texture?: SkinTextureConfig;
  /** 动态背景（可选，缺省 = none） */
  background?: SkinBackgroundConfig;
  /** 徽标（可选，缺省 = 关闭） */
  badge?: SkinBadgeConfig;
}

let cached: SkinConfig = { ...DEFAULT_SKIN };

// ── 订阅机制：让 App 等组件监听皮肤变更 ────────
type Listener = (config: SkinConfig) => void;
const listeners = new Set<Listener>();

export function subscribeSkin(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function notify(): void {
  for (const l of listeners) l(cached);
}

function applyConfig(config: SkinConfig): void {
  const root = document.documentElement;
  const primary = config.primaryColor || DEFAULT_SKIN.primaryColor;
  root.style.setProperty('--color-accent', primary);
  root.style.setProperty('--color-accent-hover', darkenColor(primary, 35));
  root.style.setProperty('--color-accent-subtle', toRgba(primary, 0.12));
  root.style.setProperty('--color-accent-glow', toRgba(primary, 0.25));
  // 压在强调色上的前景：按强调色亮度选深/浅，保证对比度（亮色→深字，暗色→浅字）
  root.style.setProperty('--color-on-accent', onAccentColor(primary));

  applyTextureVars(config, root);
}

function applyTextureVars(config: SkinConfig, root: HTMLElement): void {
  const texture = config.texture ?? DEFAULT_TEXTURE;
  const layers = texture.layers ?? [];
  const sizeMode = texture.size ?? 'cover';
  const hasCustom = layers.includes('custom') && !!texture.customImage;
  const hasGrid = layers.includes('grid');
  const gridOnly = !hasCustom && hasGrid;

  root.style.setProperty('--skin-grid', hasGrid ? gridBackgroundUrl() : 'none');
  root.style.setProperty('--skin-grid-opacity', String(texture.gridOpacity ?? DEFAULT_GRID_OPACITY));
  root.style.setProperty('--texture', hasCustom ? buildTextureBackground('custom', backendUrl(texture.customImage!)) : 'none');
  root.style.setProperty('--texture-repeat', sizeMode === 'repeat' ? 'repeat' : 'no-repeat');
  root.style.setProperty('--texture-size', sizeMode === 'repeat' ? 'auto' : sizeMode);
  root.style.setProperty('--texture-opacity', String(gridOnly ? DEFAULT_GRID_OPACITY : texture.opacity));
  root.style.setProperty('--texture-blur', gridOnly ? '0px' : `${texture.blur}px`);
  root.style.setProperty('--texture-blend', gridOnly ? 'normal' : texture.blend);
}

export async function loadSkinConfig(): Promise<SkinConfig> {
  const data = await readJson<Partial<SkinConfig>>('skin-config.json');
  const config = data ? normalizeSkinConfig(data) : { ...DEFAULT_SKIN };
  cached = config;
  applyConfig(config);
  // 通知所有订阅者（Sidebar 等独立组件）：初始加载完成。
  // 否则它们仍持有挂载时的 DEFAULTS（如 badge.enabled=false），
  // 直到用户手动改动触发 saveSkinConfig 才会更新 —— 表现为「刷新后徽标消失」。
  notify();
  return config;
}

/** 防抖写文件：连续 patch 时只在最后一次 250ms 后落盘 */
let writeTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleWrite(): void {
  if (writeTimer) clearTimeout(writeTimer);
  writeTimer = setTimeout(() => {
    writeTimer = null;
    // 后台写，失败仅 console，不阻塞用户操作
    persistSkinConfig(cached).catch(err => {
      console.error('[skin] 持久化失败:', err);
    });
  }, 250);
}

/**
 * 立即应用 + 异步落盘（防抖 250ms）。
 *
 * 同步路径：更新 cached → 应用 CSS 变量 → 立刻 return。
 * 这样 React 控件不会等 HTTP 往返，滑杆 / 颜色 picker 不卡顿。
 */
export function saveSkinConfig(patch: Partial<SkinConfig>): SkinConfig {
  const next = { ...cached, ...patch };
  const texture = patch.texture;
  if (texture?.gridOpacity !== undefined) {
    next.texture = { ...texture, gridOpacity: normalizeGridOpacity(texture.gridOpacity) };
  }
  cached = next;
  applyConfig(next);
  scheduleWrite();
  notify();
  return next;
}

/**
 * 开关某一底纹图层（多选）。加入 / 移除该 layer。
 * 从「无任何图层」变为「首次启用」时，套用该图层的建议 opacity/blur/blend。
 */
export function toggleTextureLayer(layer: TextureLayer): SkinConfig {
  const current = cached.texture ?? DEFAULT_TEXTURE;
  const has = current.layers.includes(layer);
  const layers = has
    ? current.layers.filter(l => l !== layer)
    : [...current.layers, layer];
  const wasEmpty = !current.layers.some(item => item === 'grid' || item === 'custom');
  const defaults = getTextureDefaults(layer === 'video' ? 'none' : layer);
  const texture: SkinTextureConfig = {
    ...current,
    layers,
    // 从空到有：以新图层的建议值起步；否则沿用用户已调的参数
    opacity: wasEmpty && !has && layer !== 'video' ? defaults.opacity : current.opacity,
    blur: wasEmpty && !has && layer !== 'video' ? defaults.blur : current.blur,
    blend: wasEmpty && !has && layer !== 'video' ? (defaults.blend as TextureBlend) : current.blend,
  };
  return saveSkinConfig({ texture });
}

/** Choose the primary surface while retaining the saved media and grid overlay. */
export function setPrimarySurface(mode: PrimarySurfaceMode): SkinConfig {
  return saveSkinConfig({ texture: selectSkinBackground(cached.texture, mode) });
}

/** 上传自定义图片（File → data URL → 持久化 + 自动切到 custom 类型） */
const TEXTURE_EXT: Record<string, string> = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif',
  'image/webp': 'webp', 'image/svg+xml': 'svg', 'image/bmp': 'bmp',
  'image/avif': 'avif',
};

function isUploadedTexturePath(path?: string): path is string {
  return path !== undefined && path !== DEFAULT_TEXTURE.customPath
    && /^skin-textures\/custom-\d+\.(?:png|jpg|gif|webp|svg|bmp|avif)$/.test(path);
}

export async function uploadCustomTexture(file: File): Promise<SkinConfig> {
  const ext = TEXTURE_EXT[file.type] ?? 'png';
  const version = Date.now();
  const storePath = `skin-textures/custom-${version}.${ext}`;

  const previous = cached.texture ?? DEFAULT_TEXTURE;
  await uploadBinary(storePath, file);
  const current = cached.texture ?? DEFAULT_TEXTURE;
  if (current.customImage !== previous.customImage || current.customPath !== previous.customPath) {
    if (current.customPath !== storePath) await deleteFile(storePath);
    return getSkinConfig();
  }
  const defaults = getTextureDefaults('custom');
  const texture: SkinTextureConfig = { ...current,
    // A selection made during upload takes priority. Keep the completed image available for later.
    layers: current.layers.includes('custom') || current.layers !== previous.layers
      ? current.layers : [...current.layers, 'custom'],
    opacity: current.customImage ? current.opacity : defaults.opacity,
    customImage: fileUrl(storePath, version),
    customPath: storePath,
  };
  const next = saveSkinConfig({ texture });
  const oldPath = current.customPath;
  if (isUploadedTexturePath(oldPath) && oldPath !== storePath) {
    // Retire the previous file only after the replacement reference is durable.
    void persistSkinConfig(next).then(() => deleteFile(oldPath), () => {});
  }
  return next;
}

/** Detach the wallpaper before reclaiming its uploaded file. */
export async function clearCustomTexture(): Promise<SkinConfig> {
  const current = cached.texture ?? DEFAULT_TEXTURE;
  const next = saveSkinConfig({
    texture: {
      ...current,
      customImage: undefined,
      customPath: undefined,
    },
  });
  if (writeTimer) clearTimeout(writeTimer);
  writeTimer = null;
  try {
    await persistSkinConfig(next);
  } catch (error) {
    const latest = cached.texture;
    if (latest && !latest.customImage && !latest.customPath) {
      patchTexture({ customImage: current.customImage, customPath: current.customPath });
    }
    throw error;
  }
  if (isUploadedTexturePath(current.customPath)
    && cached.texture?.customPath !== current.customPath) await deleteFile(current.customPath);
  return getSkinConfig();
}

/** 微调底纹参数（保持类型不变） */
export function patchTexture(patch: Partial<SkinTextureConfig>): SkinConfig {
  const current = cached.texture ?? DEFAULT_TEXTURE;
  return saveSkinConfig({ texture: { ...current, ...patch } });
}

/** 切换动态背景类型 */
export function applyBackground(type: BackgroundType): SkinConfig {
  const current = cached.background ?? DEFAULT_BACKGROUND;
  return saveSkinConfig({ background: { ...current, type } });
}

/** 微调等高线参数（保持类型不变） */
export function patchContour(patch: Partial<ContourParams>): SkinConfig {
  const current = cached.background ?? DEFAULT_BACKGROUND;
  return saveSkinConfig({
    background: { ...current, contour: { ...current.contour, ...patch } },
  });
}

/** 微调风线参数（保持类型不变） */
export function patchWind(patch: Partial<WindParams>): SkinConfig {
  const current = cached.background ?? DEFAULT_BACKGROUND;
  return saveSkinConfig({
    background: { ...current, wind: { ...current.wind, ...patch } },
  });
}

/** 微调徽标配置 */
export function patchBadge(patch: Partial<SkinBadgeConfig>): SkinConfig {
  const current = cached.badge ?? DEFAULT_BADGE;
  return saveSkinConfig({ badge: { ...current, ...patch } });
}

export function getSkinConfig(): SkinConfig {
  return { ...cached };
}
