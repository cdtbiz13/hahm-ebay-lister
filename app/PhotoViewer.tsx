"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

export interface ViewerPhoto {
  src: string;
  label?: string;
}

const ZOOMS = [1, 2, 3, 4];

/**
 * Full-screen photo viewer (read tags up close).
 * - Tap/click the photo: zoom in at that spot; tap again at max to reset.
 * - + / − buttons or mouse wheel zoom; when zoomed, drag/scroll to pan.
 * - ◀ ▶, arrow keys or a swipe (not zoomed) flip through the item's photos.
 * - ✕, Esc or a tap on the dark background closes it.
 * Only shows photos — it never changes order, covers or anything posted.
 */
export function PhotoViewer({
  photos,
  startIndex = 0,
  onClose,
}: {
  photos: ViewerPhoto[];
  startIndex?: number;
  onClose: () => void;
}) {
  const [index, setIndex] = useState(() => Math.min(Math.max(startIndex, 0), Math.max(photos.length - 1, 0)));
  const [zoomIdx, setZoomIdx] = useState(0);
  const stageRef = useRef<HTMLDivElement>(null);
  const swipeStart = useRef<{ x: number; y: number } | null>(null);
  const zoom = ZOOMS[zoomIdx];
  const count = photos.length;
  const photo = photos[index];

  const go = useCallback(
    (step: number) => {
      if (count < 2) return;
      setIndex((i) => (i + step + count) % count);
      setZoomIdx(0);
    },
    [count]
  );

  // Zoom keeping the point (fx, fy) — fractions of the stage — in place.
  const zoomTo = useCallback((nextIdx: number, fx = 0.5, fy = 0.5) => {
    const stage = stageRef.current;
    const clamped = Math.min(Math.max(nextIdx, 0), ZOOMS.length - 1);
    if (!stage) {
      setZoomIdx(clamped);
      return;
    }
    const prevW = stage.scrollWidth;
    const prevH = stage.scrollHeight;
    const px = (stage.scrollLeft + fx * stage.clientWidth) / prevW;
    const py = (stage.scrollTop + fy * stage.clientHeight) / prevH;
    setZoomIdx(clamped);
    requestAnimationFrame(() => {
      stage.scrollLeft = px * stage.scrollWidth - fx * stage.clientWidth;
      stage.scrollTop = py * stage.scrollHeight - fy * stage.clientHeight;
    });
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowLeft") go(-1);
      else if (e.key === "ArrowRight") go(1);
      else if (e.key === "+" || e.key === "=") zoomTo(zoomIdx + 1);
      else if (e.key === "-") zoomTo(zoomIdx - 1);
    };
    window.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [onClose, go, zoomTo, zoomIdx]);

  // Wheel: not zoomed → wheel zooms in/out; zoomed → wheel pans, Ctrl+wheel
  // (or a trackpad pinch) zooms. Native listener so preventDefault works.
  const zoomIdxRef = useRef(zoomIdx);
  zoomIdxRef.current = zoomIdx;
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    let last = 0;
    const onWheel = (e: WheelEvent) => {
      const z = zoomIdxRef.current;
      if (z > 0 && !e.ctrlKey) return; // let it pan
      if (Math.abs(e.deltaY) < 1) return;
      e.preventDefault();
      const now = Date.now();
      if (now - last < 200) return; // one step per flick (trackpads fire many events)
      last = now;
      const r = stage.getBoundingClientRect();
      zoomTo(z + (e.deltaY < 0 ? 1 : -1), (e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
    };
    stage.addEventListener("wheel", onWheel, { passive: false });
    return () => stage.removeEventListener("wheel", onWheel);
  }, [zoomTo]);

  if (!photo) return null;

  const pointFraction = (clientX: number, clientY: number) => {
    const r = stageRef.current?.getBoundingClientRect();
    if (!r) return { fx: 0.5, fy: 0.5 };
    return { fx: (clientX - r.left) / r.width, fy: (clientY - r.top) / r.height };
  };

  // Portal to <body> so it covers the whole screen even inside the picker.
  return createPortal(
    <div className="pv-backdrop" role="dialog" aria-modal="true" aria-label="Photo viewer">
      <div className="pv-bar">
        <span className="pv-count">
          {count > 1 ? `${index + 1} / ${count}` : ""}
          {photo.label ? ` · ${photo.label}` : ""}
        </span>
        <div className="pv-tools">
          <button type="button" aria-label="Zoom out" disabled={zoomIdx === 0} onClick={() => zoomTo(zoomIdx - 1)}>
            −
          </button>
          <span className="pv-zoom">{zoom}×</span>
          <button
            type="button"
            aria-label="Zoom in"
            disabled={zoomIdx === ZOOMS.length - 1}
            onClick={() => zoomTo(zoomIdx + 1)}
          >
            +
          </button>
          <button type="button" className="pv-close" aria-label="Close" onClick={onClose}>
            ✕
          </button>
        </div>
      </div>

      <div
        ref={stageRef}
        className={`pv-stage${zoom > 1 ? " zoomed" : ""}`}
        onClick={(e) => {
          if (e.target === e.currentTarget && zoom === 1) onClose();
        }}
        onTouchStart={(e) => {
          if (e.touches.length === 1) swipeStart.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
          else swipeStart.current = null;
        }}
        onTouchEnd={(e) => {
          const s = swipeStart.current;
          swipeStart.current = null;
          if (!s || zoom > 1) return;
          const t = e.changedTouches[0];
          const dx = t.clientX - s.x;
          const dy = t.clientY - s.y;
          if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) go(dx < 0 ? 1 : -1);
        }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={photo.src}
          alt={photo.label || `Photo ${index + 1}`}
          draggable={false}
          style={zoom > 1 ? { width: `${zoom * 100}%`, maxWidth: "none", maxHeight: "none" } : undefined}
          onClick={(e) => {
            e.stopPropagation();
            const { fx, fy } = pointFraction(e.clientX, e.clientY);
            zoomTo(zoomIdx === ZOOMS.length - 1 ? 0 : zoomIdx + 1, fx, fy);
          }}
        />
      </div>

      {count > 1 && (
        <>
          <button type="button" className="pv-nav pv-prev" aria-label="Previous photo" onClick={() => go(-1)}>
            ◀
          </button>
          <button type="button" className="pv-nav pv-next" aria-label="Next photo" onClick={() => go(1)}>
            ▶
          </button>
        </>
      )}
    </div>,
    document.body
  );
}
