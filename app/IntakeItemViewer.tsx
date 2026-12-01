"use client";

import { useEffect, useState } from "react";
import { apiPost } from "@/lib/api-client";
import type { AwaitingItem } from "@/lib/intake-client";
import { PhotoViewer, type ViewerPhoto } from "./PhotoViewer";

/** How many photos an intake item has (Full + Tag + Extra). */
export function intakePhotoCount(it: Pick<AwaitingItem, "thumb" | "hasTag" | "hasExtra">): number {
  return (it.thumb ? 1 : 0) + (it.hasTag ? 1 : 0) + (it.hasExtra ? 1 : 0);
}

/**
 * Full-screen viewer for an intake item's photos. Opens on the Full photo
 * right away; the Tag and Extra photos load on demand (they're kept out of the
 * intake list so it stays fast).
 */
export function IntakeItemViewer({ item, onClose }: { item: AwaitingItem; onClose: () => void }) {
  const label = `${item.tempId} · ${item.idLine}`;
  const [photos, setPhotos] = useState<ViewerPhoto[]>(() =>
    item.thumb ? [{ src: item.thumb, label: `Full · ${label}` }] : []
  );
  const [loading, setLoading] = useState(Boolean(item.hasTag || item.hasExtra));

  useEffect(() => {
    if (!item.hasTag && !item.hasExtra) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await apiPost("/api/intake/photos", { action: "get", tempId: item.tempId });
        const d = (await res.json()) as { ok?: boolean; photos?: { full: string; tag: string; extra: string } };
        if (cancelled || !d.ok || !d.photos) return;
        const next: ViewerPhoto[] = [];
        const full = d.photos.full || item.thumb;
        if (full) next.push({ src: full, label: `Full · ${label}` });
        if (d.photos.tag) next.push({ src: d.photos.tag, label: `Tag · ${label}` });
        if (d.photos.extra) next.push({ src: d.photos.extra, label: `Extra · ${label}` });
        if (next.length) setPhotos(next);
      } catch {
        /* keep showing the full photo */
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [item.tempId, item.thumb, item.hasTag, item.hasExtra, label]);

  if (photos.length === 0) return null;
  return (
    <PhotoViewer
      photos={loading ? photos.map((p) => ({ ...p, label: `${p.label} · loading tag/extra…` })) : photos}
      onClose={onClose}
    />
  );
}
