import { useRef, useState } from 'react';
import { useLocale } from '../../i18n/LocaleContext';
import { backendUrl } from '../../lib/backend-client';
import { DEFAULT_TEXTURE } from '../../store/skin-config';
import {
  clearCustomTexture,
  patchTexture,
  uploadCustomTexture,
  type SkinConfig,
  type SkinTextureConfig,
  type TextureBlend,
  type TextureSize,
} from '../../store/skin';
import { useConfirm } from '../common/ConfirmDialog';
import { GlassOptionPicker } from '../common/GlassOptionPicker';
import '../../styles/components/skin-custom.css';

interface Props {
  config: SkinConfig;
  onApply: (next: SkinConfig) => void;
  onError?: (message: string) => void;
}

function ImageSettings({ texture, disabled, onPatch }: {
  texture: SkinTextureConfig;
  disabled: boolean;
  onPatch: (patch: Partial<SkinTextureConfig>) => void;
}) {
  const { locale } = useLocale();
  const zh = locale === 'zh-CN';
  const sizeOptions: { value: TextureSize; label: string }[] = [
    { value: 'cover', label: zh ? '裁剪铺满' : 'Fill and crop' },
    { value: 'contain', label: zh ? '完整显示' : 'Fit inside' },
    { value: 'repeat', label: zh ? '平铺' : 'Tile' },
  ];
  const blendOptions: { value: TextureBlend; label: string }[] = [
    { value: 'normal', label: zh ? '正常' : 'Normal' },
    { value: 'screen', label: zh ? '滤色' : 'Screen' },
    { value: 'overlay', label: zh ? '叠加' : 'Overlay' },
    { value: 'soft-light', label: zh ? '柔光' : 'Soft light' },
    { value: 'multiply', label: zh ? '正片叠底' : 'Multiply' },
  ];
  const opacity = Math.round(texture.opacity * 100);
  const sizeLabel = zh ? '平铺方式' : 'Image fit';
  const blendLabel = zh ? '混合模式' : 'Blend mode';

  return <div className="skin-panel__texture-controls">
    <div className="skin-panel__select-row skin-panel__media-select">
      <span className="skin-panel__slider-label">{sizeLabel}</span>
      <GlassOptionPicker label={sizeLabel} options={sizeOptions} value={texture.size ?? 'cover'} disabled={disabled}
        onChange={size => onPatch({ size })} />
    </div>
    <label className="skin-panel__slider-row">
      <span className="skin-panel__slider-label">
        {zh ? '不透明度' : 'Opacity'}<span className="skin-panel__slider-value" aria-hidden="true">{opacity}%</span>
      </span>
      <input type="range" min={0} max={100} step={1} value={opacity} aria-valuetext={`${opacity}%`} disabled={disabled}
        className="skin-panel__slider" onChange={event => onPatch({ opacity: Number(event.target.value) / 100 })} />
    </label>
    <label className="skin-panel__slider-row">
      <span className="skin-panel__slider-label">
        {zh ? '模糊' : 'Blur'}<span className="skin-panel__slider-value" aria-hidden="true">{texture.blur}px</span>
      </span>
      <input type="range" min={0} max={20} step={1} value={texture.blur} aria-valuetext={`${texture.blur}px`} disabled={disabled}
        className="skin-panel__slider" onChange={event => onPatch({ blur: Number(event.target.value) })} />
    </label>
    <div className="skin-panel__select-row skin-panel__media-select">
      <span className="skin-panel__slider-label">{blendLabel}</span>
      <GlassOptionPicker label={blendLabel} options={blendOptions} value={texture.blend} disabled={disabled}
        onChange={blend => onPatch({ blend })} />
    </div>
  </div>;
}

export default function SkinCustomTextureControl({ config, onApply, onError }: Props) {
  const confirm = useConfirm();
  const { locale, t } = useLocale();
  const zh = locale === 'zh-CN';
  const removingRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const pickButtonRef = useRef<HTMLButtonElement>(null);
  const [uploading, setUploading] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState('');
  const [failedImage, setFailedImage] = useState('');
  const texture = config.texture;
  const image = texture?.customImage ? backendUrl(texture.customImage) : '';
  const hasDefaultImage = !!image && texture?.customPath === DEFAULT_TEXTURE.customPath;
  const previewError = !!image && image === failedImage;

  function reportError(message: string) {
    setError(message);
    onError?.(message);
  }

  async function upload(file: File) {
    if (uploading || removingRef.current) return;
    if (!file.type.startsWith('image/')) {
      reportError(zh ? '请选择图片文件' : 'Choose an image file');
      return;
    }
    if (file.size > 20 * 1024 * 1024) {
      reportError(zh ? '图片大小不能超过 20 MB' : 'The image must be 20 MB or smaller');
      return;
    }
    setUploading(true);
    reportError('');
    try {
      onApply(await uploadCustomTexture(file));
    } catch (cause) {
      reportError(cause instanceof Error ? cause.message : (zh ? '图片上传失败' : 'Image upload failed'));
    } finally {
      setUploading(false);
    }
  }

  async function clear() {
    if (uploading || removingRef.current) return;
    removingRef.current = true;
    setRemoving(true);
    try {
      if (await confirm({ title: t('skin.deleteImageTitle'), message: t('skin.deleteImageMessage'),
        confirmText: t('common.delete'), danger: true })) {
        onApply(await clearCustomTexture());
        reportError('');
      }
    } catch (cause) {
      reportError(cause instanceof Error ? cause.message : (zh ? '图片删除失败' : 'Image removal failed'));
    } finally {
      removingRef.current = false;
      setRemoving(false);
    }
  }

  function useDefaultWallpaper() {
    onApply(patchTexture({
      customImage: DEFAULT_TEXTURE.customImage,
      customPath: DEFAULT_TEXTURE.customPath,
      ...(texture?.opacity === 0 ? { opacity: DEFAULT_TEXTURE.opacity } : {}),
    }));
    reportError('');
    pickButtonRef.current?.focus({ preventScroll: true });
  }

  return <div className="skin-panel__custom-control">
    <input ref={fileInputRef} type="file" accept="image/*" hidden
      onChange={event => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = '';
        if (file) void upload(file);
      }} />
    <div className={image ? 'skin-panel__preview-row' : undefined}>
      {image && !previewError && <img className="skin-panel__preview" src={image}
        alt={zh ? '当前壁纸预览' : 'Current wallpaper preview'} onError={() => setFailedImage(image)} />}
      <div className="skin-panel__preview-actions">
        <button ref={pickButtonRef} type="button" disabled={uploading || removing}
          className={image ? 'skin-panel__action-btn' : 'skin-panel__upload-btn'} onClick={() => fileInputRef.current?.click()}
          title={image ? (zh ? '图片限 20 MB' : 'Images up to 20 MB') : undefined}>
          {uploading ? (zh ? '正在上传…' : 'Uploading…')
            : image ? (zh ? '换图' : 'Replace image') : (zh ? '选择图片（≤ 20 MB）' : 'Choose an image (up to 20 MB)')}
        </button>
        {image && <button type="button" className="skin-panel__action-btn skin-panel__action-btn--danger"
          disabled={uploading || removing} onClick={() => void clear()}>{t('common.delete')}</button>}
        {!hasDefaultImage && <button type="button" className="skin-panel__action-btn" disabled={uploading || removing}
          onClick={useDefaultWallpaper}>{zh ? '使用默认壁纸' : 'Use default wallpaper'}</button>}
      </div>
    </div>
    {image && texture && !previewError && <ImageSettings texture={texture} disabled={uploading || removing}
      onPatch={patch => onApply(patchTexture(patch))} />}
    {!onError && error && <div className="skin-panel__error" role="alert">{error}</div>}
    {previewError && <div className="skin-panel__error" role="alert">
      {zh ? '壁纸无法读取，可选择其他图片。' : 'The wallpaper could not be loaded. Choose another image.'}
    </div>}
  </div>;
}
