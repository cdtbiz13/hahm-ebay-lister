"use client";

import { useState } from "react";
import type { Photo } from "@/lib/types";
import { PhotoViewer } from "./PhotoViewer";

/**
 * Photo order on a finished listing card, before it's scheduled/posted.
 * The order shown is exactly what eBay gets; the first photo is the cover
 * (search thumbnail). Drag to reorder, or use ◀ ▶ / "Make cover".
 * Tap a photo to open it full screen (zoom to read tags).
 * Without onReorder (posted, or nothing to reorder) it's view-only.
 */
export function CardPhotoOrder({
  photoIds,
  photoById,
  onReorder,
  aiSkip,
  onToggleAiSkip,
}: {
  photoIds: string[];
  photoById: (id: string) => Photo | undefined;
  onReorder?: (fromIndex: number, toIndex: number) => void;
  aiSkip?: Set<string>;
  onToggleAiSkip?: (photoId: string) => void;
}) {
  const canMove = !!onReorder && photoIds.length > 1;
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);
  const [viewIndex, setViewIndex] = useState<number | null>(null);
  const reset = () => {
    setDragIndex(null);
    setOverIndex(null);
  };

  return (
    <div className="result-field">
      <label>
        {canMove ? "Photo order" : "Photos"}{" "}
        <span className="count">
          {canMove ? "first photo = eBay thumbnail · drag or use the arrows · tap to enlarge" : "tap a photo to enlarge"}
        </span>
      </label>
      <div className="card-photos">
        {photoIds.map((id, i) => {
          const p = photoById(id);
          if (!p) return null;
          const cls = ["card-photo"];
          if (dragIndex === i) cls.push("dragging");
          if (overIndex === i && dragIndex !== null && dragIndex !== i) cls.push("drop-target");
          if (aiSkip?.has(id)) cls.push("ai-off");
          return (
            <figure
              key={id}
              className={cls.join(" ")}
              draggable={canMove || undefined}
              onDragStart={(e) => {
                if (!canMove) return;
                e.dataTransfer.effectAllowed = "move";
                setDragIndex(i);
              }}
              onDragEnter={() => canMove && setOverIndex(i)}
              onDragOver={(e) => canMove && e.preventDefault()}
              onDrop={() => {
                // A click that wiggled into a tiny drag lands back on the same
                // photo — treat it as the click it was and open the viewer.
                if (dragIndex === i) setViewIndex(i);
                else if (canMove && dragIndex !== null) onReorder!(dragIndex, i);
                reset();
              }}
              onDragEnd={reset}
            >
              <div className="card-photo-img">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={p.previewUrl}
                  alt={`Photo ${i + 1}`}
                  className="zoomable"
                  draggable={false}
                  onClick={() => setViewIndex(i)}
                />
                {i === 0 ? (
                  <span className="thumb-cover-badge">Cover</span>
                ) : (
                  <span className="card-photo-num">{i + 1}</span>
                )}
                {onToggleAiSkip && (
                  <button
                    type="button"
                    className={`card-photo-ai${aiSkip?.has(id) ? " off" : ""}`}
                    aria-label={aiSkip?.has(id) ? "Let Claude read this photo" : "eBay only: Claude won't read this photo"}
                    title={aiSkip?.has(id) ? "eBay only (tap to let Claude read it)" : "Tap: eBay only, Claude won't read it"}
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleAiSkip(id);
                    }}
                  >
                    {aiSkip?.has(id) ? "🚫" : "👁"}
                  </button>
                )}
                {aiSkip?.has(id) && <span className="card-photo-ebayonly">eBay only</span>}
              </div>
              {canMove && (
              <div className="card-photo-moves">
                <button type="button" aria-label="Move left" disabled={i === 0} onClick={() => onReorder!(i, i - 1)}>
                  ◀
                </button>
                {i !== 0 && (
                  <button type="button" className="make-cover" onClick={() => onReorder!(i, 0)}>
                    Cover
                  </button>
                )}
                <button
                  type="button"
                  aria-label="Move right"
                  disabled={i === photoIds.length - 1}
                  onClick={() => onReorder!(i, i + 1)}
                >
                  ▶
                </button>
              </div>
              )}
            </figure>
          );
        })}
      </div>
      {viewIndex !== null && (
        <PhotoViewer
          photos={photoIds
            .map((id) => photoById(id))
            .filter((x): x is Photo => Boolean(x))
            .map((x) => ({ src: x.previewUrl }))}
          startIndex={viewIndex}
          onClose={() => setViewIndex(null)}
        />
      )}
    </div>
  );
}
