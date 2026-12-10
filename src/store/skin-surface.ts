import type { SkinTextureConfig } from './skin';
import { DEFAULT_TEXTURE } from './skin-config';
import { backgroundVideoUrl } from './skin-video';

export type PrimarySurfaceMode = 'atmosphere' | 'image' | 'video';

export function getSkinBackgroundMode(texture?: SkinTextureConfig): PrimarySurfaceMode {
  // Keep the selected media controls visible while a wallpaper has yet to be uploaded.
  if (texture?.layers.includes('video')) return 'video';
  return texture?.layers.includes('custom') ? 'image' : 'atmosphere';
}

export function hasSkinWallpaper(texture?: SkinTextureConfig): boolean {
  if (!texture) return false;
  return (texture.layers.includes('video') && Boolean(backgroundVideoUrl(texture.video?.id)))
    || (texture.layers.includes('custom') && Boolean(texture.customImage?.trim()));
}

/** Preserve disabled media and their settings. An explicitly selected image starts visible. */
export function selectSkinBackground(texture: SkinTextureConfig | undefined, mode: PrimarySurfaceMode): SkinTextureConfig {
  const current = texture ?? DEFAULT_TEXTURE;
  const layers = current.layers.filter(layer => layer === 'grid');
  if (mode === 'image') return {
    ...current, layers: [...layers, 'custom'], opacity: current.opacity === 0 ? DEFAULT_TEXTURE.opacity : current.opacity,
  };
  if (mode === 'video') return { ...current, layers: [...layers, 'video'] };
  return { ...current, layers };
}
