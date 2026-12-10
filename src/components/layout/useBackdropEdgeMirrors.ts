import { useLayoutEffect, type RefObject } from 'react';

type MediaLayer = HTMLCanvasElement | HTMLVideoElement;
type CanvasRef = RefObject<HTMLCanvasElement | null>;

function sampleLayer(element: MediaLayer) {
  const bounds = element.getBoundingClientRect();
  const style = getComputedStyle(element);
  const video = element instanceof HTMLVideoElement;
  const width = video ? element.videoWidth : element.width;
  const height = video ? element.videoHeight : element.height;
  let image = bounds;
  if (video && width && height && (style.objectFit === 'cover' || style.objectFit === 'contain')) {
    const ratio = (style.objectFit === 'cover' ? Math.max : Math.min)(bounds.width / width, bounds.height / height);
    const w = width * ratio, h = height * ratio;
    image = new DOMRect(bounds.x + (bounds.width - w) / 2, bounds.y + (bounds.height - h) / 2, w, h);
  }
  return { element, bounds, image, width, height, opacity: Number(style.opacity), background: style.backgroundColor };
}

type Frame = ReturnType<typeof sampleLayer>;

/** Crop in the source bitmap's own pixels, including canvases with a different DPR. */
function drawCrop(ctx: CanvasRenderingContext2D, frame: Frame, band: DOMRect) {
  const { element, bounds, image, width, height } = frame;
  const x = Math.max(band.left, bounds.left, image.left), y = Math.max(band.top, bounds.top, image.top);
  const w = Math.min(band.right, bounds.right, image.right) - x;
  const h = Math.min(band.bottom, bounds.bottom, image.bottom) - y;
  if (w <= 0 || h <= 0 || !width || !height) return;
  if (element instanceof HTMLVideoElement && element.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
  const sx = width / image.width, sy = height / image.height;
  ctx.drawImage(element, (x - image.x) * sx, (y - image.y) * sy, w * sx, h * sy, x, y, w, h);
}

function prepare(canvas: HTMLCanvasElement, band: DOMRect) {
  const width = Math.round(band.width * window.devicePixelRatio), height = Math.round(band.height * window.devicePixelRatio);
  if (!width || !height) return null;
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const sx = width / band.width, sy = height / band.height;
  ctx.setTransform(sx, 0, 0, sy, -band.x * sx, -band.y * sy);
  ctx.clearRect(band.x, band.y, band.width, band.height);
  return ctx;
}

function paintBand(target: HTMLCanvasElement, videoBuffer: HTMLCanvasElement, frames: Frame[], band: DOMRect) {
  const ctx = prepare(target, band);
  if (!ctx) return;
  for (const frame of frames) {
    ctx.globalAlpha = frame.opacity;
    if (frame.element instanceof HTMLVideoElement) {
      // Video opacity applies once to the frame and its CSS letterbox background together.
      const video = prepare(videoBuffer, band);
      if (!video) continue;
      video.fillStyle = frame.background;
      video.fillRect(frame.bounds.x, frame.bounds.y, frame.bounds.width, frame.bounds.height);
      drawCrop(video, frame, band);
      ctx.drawImage(videoBuffer, band.x, band.y, band.width, band.height);
    } else {
      drawCrop(ctx, frame, band);
    }
  }
}

export function useBackdropEdgeMirrors(source: RefObject<HTMLDivElement | null> | null,
  top: CanvasRef, bottom: CanvasRef) {
  useLayoutEffect(() => {
    const host = source?.current, first = top.current, last = bottom.current;
    if (!host || !first || !last) return;
    const bands = [first, last].map(target => ({
      target, videoBuffer: document.createElement('canvas'), bounds: new DOMRect(),
    }));
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const panel = first.closest('.page-panel');
    const viewport = first.parentElement?.parentElement;
    let layers: MediaLayer[] = [];
    let frames: Frame[] = [];
    let geometryDirty = true;
    let request = 0;
    let pendingVideo: { element: HTMLVideoElement; id: number } | null = null;

    function cancel() {
      cancelAnimationFrame(request);
      request = 0;
      if (pendingVideo) pendingVideo.element.cancelVideoFrameCallback(pendingVideo.id);
      pendingVideo = null;
    }
    function queue() {
      if (!request && !document.hidden) request = requestAnimationFrame(paint);
    }
    function invalidate() {
      geometryDirty = true;
      queue();
    }
    function paint() {
      request = 0;
      if (document.hidden) return;
      // A translated page has changing screen coordinates even while its box keeps the same size.
      const pageMoving = !motion.matches && (panel?.classList.contains('page-panel--dissolve')
        || !!viewport?.closest('[data-cyclone-panel-arrival]'));
      if (geometryDirty || pageMoving) {
        frames = layers.map(sampleLayer);
        for (const band of bands) band.bounds = band.target.getBoundingClientRect();
        for (const { target, bounds } of bands) {
          target.parentElement?.style.setProperty('--edge-source-x', `${-bounds.left}px`);
          target.parentElement?.style.setProperty('--edge-source-y', `${-bounds.top}px`);
        }
        geometryDirty = false;
      }
      if (!bands.some(band => band.bounds.width && band.bounds.height)) return;
      for (const { target, videoBuffer, bounds } of bands) {
        if (frames.length) paintBand(target, videoBuffer, frames, bounds);
        else if (target.width) target.width = 0;
      }
      if (pageMoving || layers.some(el => el instanceof HTMLCanvasElement
        && (!motion.matches || !el.hasAttribute('data-static-on-reduced-motion')))) {
        queue();
        return;
      }
      const video = layers.find((el): el is HTMLVideoElement =>
        el instanceof HTMLVideoElement && !el.paused && !el.ended);
      if (!video || pendingVideo) return;
      if (!video.requestVideoFrameCallback) return queue();
      pendingVideo = { element: video, id: video.requestVideoFrameCallback(() => {
        pendingVideo = null;
        if (!request) paint();
      }) };
    }
    const discover = () => {
      cancel();
      layers = Array.from(host.querySelectorAll<MediaLayer>('canvas, video'));
      if (!layers.some(el => el instanceof HTMLVideoElement)) {
        for (const { videoBuffer } of bands) videoBuffer.width = 0;
      }
      invalidate();
    };
    function visibility() {
      if (document.hidden) cancel();
      else invalidate();
    }

    const mutations = new MutationObserver(discover);
    mutations.observe(host, { childList: true, subtree: true, attributes: true });
    if (panel) mutations.observe(panel, { attributes: true, attributeFilter: ['class', 'style'] });
    mutations.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class', 'data-theme'] });
    const resize = new ResizeObserver(() => {
      // Composer reflow moves the bottom edge after rAF. Repaint before that layout reaches the screen.
      geometryDirty = true;
      cancel();
      paint();
    });
    for (const { target } of bands) resize.observe(target, { box: 'device-pixel-content-box' });
    if (viewport) resize.observe(viewport);
    const videoEvents = ['play', 'pause', 'loadeddata', 'seeked', 'emptied', 'resize'];
    for (const event of videoEvents) host.addEventListener(event, invalidate, true);
    motion.addEventListener('change', invalidate);
    window.addEventListener('resize', invalidate);
    window.visualViewport?.addEventListener('resize', invalidate);
    document.addEventListener('visibilitychange', visibility);
    discover();
    return () => {
      cancel();
      mutations.disconnect();
      resize.disconnect();
      for (const event of videoEvents) host.removeEventListener(event, invalidate, true);
      motion.removeEventListener('change', invalidate);
      window.removeEventListener('resize', invalidate);
      window.visualViewport?.removeEventListener('resize', invalidate);
      document.removeEventListener('visibilitychange', visibility);
      for (const { target } of bands) target.width = 0;
    };
  }, [source, top, bottom]);
}
