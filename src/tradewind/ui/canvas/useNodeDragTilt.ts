import { useCallback, useEffect, useRef, type RefObject } from 'react';
import type { OnNodeDrag } from '@xyflow/react';

const tiltProperty = '--tw-drag-tilt';

function pointerSample(event: Parameters<OnNodeDrag>[0]) {
  // React Flow supplies the original mouse or touch event to the drag callbacks.
  const input = (event.nativeEvent ?? event) as MouseEvent | TouchEvent;
  const point = 'touches' in input ? input.touches[0] : input;
  return point ? { x: point.clientX, y: point.clientY, time: input.timeStamp } : undefined;
}

function signedFraction(value: number) {
  return Math.min(1, Math.max(-1, value));
}

function rotation(dx: number, dy: number, elapsed: number) {
  const sampleTime = Math.max(8, Math.min(elapsed, 45));
  const pitch = 2 * signedFraction(dy / (sampleTime * 0.85));
  const roll = 1.5 * signedFraction(dx / (sampleTime * 0.85));
  const angle = Math.hypot(pitch, roll);
  if (angle < .08) return 'none';
  return `${(pitch / angle).toFixed(3)} 0 ${(roll / angle).toFixed(3)} ${Math.min(angle, 2.35).toFixed(2)}deg`;
}

export function useNodeDragTilt(canvas: RefObject<HTMLDivElement | null>, active: boolean) {
  const drag = useRef<{ faces: HTMLElement[]; pointer: NonNullable<ReturnType<typeof pointerSample>>; timer?: number } | null>(null);
  const stop = useCallback(() => {
    if (!drag.current) return;
    window.clearTimeout(drag.current.timer);
    for (const face of drag.current.faces) face.style.removeProperty(tiltProperty);
    drag.current = null;
  }, []);
  useEffect(() => {
    if (active) return stop;
  }, [active, stop]);

  const onNodeDragStart = useCallback<OnNodeDrag>((event, _node, nodes) => {
    stop();
    const root = canvas.current;
    if (!root || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const pointer = pointerSample(event);
    if (!pointer) return;
    const faces = nodes.flatMap(({ id }) => {
      const face = root.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(id)}"] > .tw-node > .tw-node__face`);
      return face ? [face] : [];
    });
    if (faces.length) drag.current = { faces, pointer };
  }, [canvas, stop]);

  const onNodeDrag = useCallback<OnNodeDrag>(event => {
    const current = drag.current;
    if (!current) return;
    const pointer = pointerSample(event);
    if (!pointer || pointer.time <= current.pointer.time) return;
    const { x, y, time } = current.pointer;
    current.pointer = pointer;
    if (pointer.x === x && pointer.y === y) return;
    const tilt = rotation(pointer.x - x, pointer.y - y, pointer.time - time);
    for (const face of current.faces) face.style.setProperty(tiltProperty, tilt);
    window.clearTimeout(current.timer);
    current.timer = window.setTimeout(() => {
      for (const face of current.faces) face.style.removeProperty(tiltProperty);
    }, 110);
  }, []);

  return { onNodeDragStart, onNodeDrag, onNodeDragStop: stop };
}
