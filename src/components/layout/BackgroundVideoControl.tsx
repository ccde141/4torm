import { useEffect, useRef, useState, type DragEvent } from 'react';
import type { SkinConfig } from '../../store/skin';
import { DEFAULT_VIDEO, type VideoBackgroundParams } from '../../store/skin-video-config';
import { replaceBackgroundVideo, removeBackgroundVideo, patchBackgroundVideo } from '../../store/skin-video-actions';
import { backgroundVideoUrl } from '../../store/skin-video';
import { useConfirm } from '../common/ConfirmDialog';
import { GlassOptionPicker } from '../common/GlassOptionPicker';
import { useLocale } from '../../i18n/LocaleContext';
import '../../styles/components/skin-video.css';

interface Props { config: SkinConfig; onApply: (next: SkinConfig) => void }

function VideoSettings({ video, disabled, onPatch }: {
  video: VideoBackgroundParams;
  disabled: boolean;
  onPatch: (patch: Partial<VideoBackgroundParams>) => void;
}) {
  const { locale } = useLocale();
  const zh = locale === 'zh-CN';
  const fitLabel = zh ? '显示方式' : 'Video fit';
  const opacity = Math.round(video.opacity * 100);
  const fitOptions = [
    { value: 'cover', label: zh ? '裁剪铺满' : 'Fill and crop' },
    { value: 'contain', label: zh ? '完整显示' : 'Fit inside' },
  ] as const;
  return <div className="skin-panel__texture-controls">
    <div className="skin-panel__select-row skin-panel__media-select">
      <span className="skin-panel__slider-label">{fitLabel}</span>
      <GlassOptionPicker label={fitLabel} options={fitOptions} value={video.fit} disabled={disabled}
        onChange={fit => onPatch({ fit })} />
    </div>
    <label className="skin-panel__slider-row">
      <span className="skin-panel__slider-label">
        {zh ? '视频强度' : 'Video opacity'}<span className="skin-panel__slider-value" aria-hidden="true">{opacity}%</span>
      </span>
      <input className="skin-panel__slider" type="range" min={0} max={100} step={1} value={opacity}
        aria-valuetext={`${opacity}%`} disabled={disabled} onChange={event => onPatch({ opacity: Number(event.target.value) / 100 })} />
    </label>
  </div>;
}

function useVideoTransfer(onApply: Props['onApply'], fallbackError: string) {
  const uploadRef = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<{ loaded: number; total: number } | null>(null);
  const [error, setError] = useState('');
  useEffect(() => () => uploadRef.current?.abort(), []);

  async function run(action: () => Promise<string | void>): Promise<void> {
    setBusy(true); setError('');
    try {
      const warning = await action();
      if (warning) setError(warning);
    } catch (cause) {
      if (!(cause instanceof Error && cause.message === '视频上传已取消')) {
        setError(cause instanceof Error ? cause.message : fallbackError);
      }
    } finally { setBusy(false); }
  }

  async function upload(file: File): Promise<void> {
    if (uploadRef.current) return;
    const controller = new AbortController();
    uploadRef.current = controller;
    setUploadProgress({ loaded: 0, total: file.size });
    try {
      await run(() => replaceBackgroundVideo(file, onApply, {
        signal: controller.signal,
        onProgress: loaded => setUploadProgress({ loaded, total: file.size }),
      }));
    } finally {
      uploadRef.current = null;
      setUploadProgress(null);
    }
  }

  return { busy, uploadProgress, error, setError, run, upload, cancel: () => uploadRef.current?.abort() };
}

export default function BackgroundVideoControl({ config, onApply }: Props) {
  const confirm = useConfirm();
  const { locale, t } = useLocale();
  const zh = locale === 'zh-CN';
  const removingRef = useRef(false);
  const restorePickerFocus = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const pickButtonRef = useRef<HTMLButtonElement>(null);
  const [dragging, setDragging] = useState(false);
  const [failedVideo, setFailedVideo] = useState('');
  const { busy, uploadProgress, error, run, upload, cancel } = useVideoTransfer(onApply, zh ? '视频处理失败' : 'Video processing failed');
  const video = config.texture?.video ?? DEFAULT_VIDEO;
  const url = backgroundVideoUrl(video.id);
  const previewError = !!url && url === failedVideo;

  useEffect(() => {
    if (!busy && restorePickerFocus.current) {
      restorePickerFocus.current = false;
      pickButtonRef.current?.focus({ preventScroll: true });
    }
  }, [busy, url]);

  async function remove(): Promise<void> {
    if (busy || removingRef.current) return;
    removingRef.current = true;
    try {
      if (await confirm({ title: t('skin.deleteVideoTitle'), message: t('skin.deleteVideoMessage'),
        confirmText: t('common.delete'), danger: true })) {
        restorePickerFocus.current = true;
        await run(() => removeBackgroundVideo(onApply));
      }
    } finally { removingRef.current = false; }
  }

  function onDrop(event: DragEvent<HTMLDivElement>): void {
    event.preventDefault(); setDragging(false);
    const file = event.dataTransfer.files[0];
    if (file && !busy) void upload(file);
  }

  const percent = uploadProgress && Math.floor(uploadProgress.loaded / uploadProgress.total * 100);
  return <div className={`skin-video-control${dragging ? ' skin-video-control--dragging' : ''}`}
    onDragOver={event => { event.preventDefault(); if (!busy) setDragging(true); }}
    onDragLeave={event => {
      if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDragging(false);
    }} onDrop={onDrop}>
    <input ref={inputRef} type="file" accept=".mp4,.webm,video/mp4,video/webm" hidden
      onChange={event => { const file = event.target.files?.[0]; if (file) void upload(file); event.target.value = ''; }} />
    {!url && <div className="skin-video-control__drop">
      {zh ? '可拖入 MP4 或 WebM 视频' : 'Drop an MP4 or WebM video here'}
    </div>}
    {uploadProgress && <div className="skin-video-control__progress" role="status">
      <span>{uploadProgress.loaded >= uploadProgress.total ? (zh ? '正在保存视频…' : 'Saving video…')
        : zh ? `正在上传 · ${percent}%` : `Uploading · ${percent}%`}</span>
      <progress value={uploadProgress.loaded} max={uploadProgress.total} aria-label={zh ? '视频上传进度' : 'Video upload progress'} />
    </div>}
    <div className={url ? 'skin-panel__preview-row' : undefined}>
      {url && !previewError && <video className="skin-video-control__preview" src={url} controls muted playsInline preload="metadata"
        aria-label={zh ? '当前视频壁纸预览' : 'Current video wallpaper preview'} onError={() => setFailedVideo(url)} />}
      <div className={url || uploadProgress ? 'skin-panel__preview-actions' : undefined}>
        <button ref={pickButtonRef} className={url || uploadProgress ? 'skin-panel__action-btn' : 'skin-panel__upload-btn'}
          type="button" disabled={busy} onClick={() => inputRef.current?.click()}>
          {busy ? (zh ? '处理中…' : 'Processing…') : url ? (zh ? '更换视频' : 'Replace video') : (zh ? '选择视频' : 'Choose video')}
        </button>
        {uploadProgress && <button className="skin-panel__action-btn" type="button" onClick={cancel}>
          {zh ? '取消上传' : 'Cancel upload'}
        </button>}
        {url && <button className="skin-panel__action-btn skin-panel__action-btn--danger" type="button" disabled={busy}
          onClick={() => void remove()}>{t('common.delete')}</button>}
      </div>
    </div>
    {url && !previewError && <VideoSettings video={video} disabled={busy} onPatch={patch => patchBackgroundVideo(patch, onApply)} />}
    {error && <div className="skin-panel__error" role="alert">{error}</div>}
    {previewError && <div className="skin-panel__error" role="alert">
      {zh ? '视频无法读取，请尝试 H.264 MP4 或 WebM。' : 'The video could not be played. Try H.264 MP4 or WebM.'}
    </div>}
  </div>;
}
