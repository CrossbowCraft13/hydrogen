import { useEffect, useRef } from 'react';
import type { Skin } from '../../shared/types';
import { prepare, START } from './themes/scenes';
import { pictureOf, themeOf } from './themes/themes';

export const lessMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** More would not show: the backgrounds are soft, and Blender needs the graphics card too. */
const MOST_PIXELS = 1_600_000;

/**
 * The theme's background, behind the page. The picture is always there. When it is live, the graphics card draws it moving on top.
 * It stands still in a window that is not in front, and moves in fewer steps while a video is being made.
 */
export function Backdrop({ skin, mode, live, busy }: { skin: Skin; mode: 'light' | 'dark'; live: boolean; busy: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const step = useRef(33);
  step.current = busy ? 50 : 33;
  useEffect(() => {
    if (!live || lessMotion()) return;
    const el = box.current!;
    let stop = () => {};
    const start = () => {
      const canvas = document.createElement('canvas');
      const scene = prepare(canvas, skin, themeOf(skin)[mode], mode === 'dark');
      if (!scene) return;
      let frame = 0, last = 0, clock = START;
      const size = () => {
        const w = el.clientWidth, h = el.clientHeight;
        const scale = Math.min(devicePixelRatio, Math.sqrt(MOST_PIXELS / Math.max(1, w * h)));
        canvas.width = Math.max(1, Math.round(w * scale)); canvas.height = Math.max(1, Math.round(h * scale));
        scene.draw(clock);
      };
      const loop = (t: number) => {
        frame = requestAnimationFrame(loop);
        if (t - last < step.current - 4) return;
        clock += Math.min(.1, (t - last) / 1000);
        last = t;
        scene.draw(clock);
      };
      const go = () => { cancelAnimationFrame(frame); last = performance.now(); if (document.hasFocus()) frame = requestAnimationFrame(loop); };
      const halt = () => cancelAnimationFrame(frame);
      // Windows can take the graphics card away, for example after sleep. The picture shows until it is back.
      const lost = (e: Event) => { e.preventDefault(); halt(); canvas.hidden = true; };
      const back = () => { stop(); start(); };
      const o = new ResizeObserver(size);
      canvas.addEventListener('webglcontextlost', lost);
      canvas.addEventListener('webglcontextrestored', back);
      addEventListener('focus', go);
      addEventListener('blur', halt);
      stop = () => {
        halt(); o.disconnect();
        canvas.removeEventListener('webglcontextlost', lost); canvas.removeEventListener('webglcontextrestored', back);
        removeEventListener('focus', go); removeEventListener('blur', halt);
        scene.end(); canvas.remove();
      };
      el.append(canvas);
      size();
      o.observe(el);
      go();
    };
    start();
    return () => stop();
  }, [skin, mode, live]);
  return <div key={`${skin}-${mode}`} ref={box} className="backdrop" aria-hidden="true" style={{ backgroundImage: `url(${pictureOf(skin, mode)})` }} />;
}
