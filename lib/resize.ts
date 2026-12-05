// Resize photos in the browser before upload.
//
// We produce TWO sizes per photo:
//   • data      — ~1024px, used for writing the listing (needs detail: tags, etc.)
//   • previewUrl — ~400px thumbnail, used for on-screen display AND for the
//                  sort step (which only needs to tell items apart). Keeping the
//                  sort payload tiny avoids Vercel's 4.5 MB request-body limit
//                  when a whole batch is sent at once.

const FULL_DIM = 1024;
const FULL_QUALITY = 0.82;
const THUMB_DIM = 360;
const THUMB_QUALITY = 0.5;

export interface ResizedImage {
  mediaType: "image/jpeg";
  data: string; // base64 (no prefix) ~1024px — for listing analysis
  previewUrl: string; // data url ~400px — for display + sorting
}

export async function resizeImage(file: File): Promise<ResizedImage> {
  const bitmap = await loadBitmap(file);
  const full = drawToJpeg(bitmap, FULL_DIM, FULL_QUALITY);
  const thumb = drawToJpeg(bitmap, THUMB_DIM, THUMB_QUALITY);
  if ("close" in bitmap) bitmap.close();
  return {
    mediaType: "image/jpeg",
    data: full.split(",")[1],
    previewUrl: thumb,
  };
}

// Small thumbnail for the intake list. It's stored in a Google Sheets cell,
// which caps out at 50,000 characters, so step the size/quality down until it fits.
export async function makeIntakeThumb(file: File, maxChars = 48_000): Promise<string> {
  const bitmap = await loadBitmap(file);
  try {
    for (const [dim, q] of [
      [260, 0.6],
      [220, 0.5],
      [180, 0.45],
      [140, 0.4],
    ] as const) {
      const url = drawToJpeg(bitmap, dim, q);
      if (url.length <= maxChars) return url;
    }
    return "";
  } finally {
    if ("close" in bitmap) bitmap.close();
  }
}

// Tag close-up for intake: ~2½× sharper than the thumbnail so the tag stays
// readable. Stored across two sheet cells, so it may use up to 96,000 chars.
export async function makeTagPhoto(file: File, maxChars = 96_000): Promise<string> {
  const bitmap = await loadBitmap(file);
  try {
    for (const [dim, q] of [
      [720, 0.62],
      [640, 0.58],
      [560, 0.55],
      [480, 0.5],
      [400, 0.45],
      [320, 0.4],
    ] as const) {
      const url = drawToJpeg(bitmap, dim, q);
      if (url.length <= maxChars) return url;
    }
    return "";
  } finally {
    if ("close" in bitmap) bitmap.close();
  }
}

// ── Keep the listing-writer request under Vercel's ~4.5 MB body limit ───────
// Claude reads at most 12 photos; heavy close-ups (fleece, logos, tags) at
// 1024px/0.82 can add up to 5–6 MB. When the base64 total is over budget the
// copies sent to Claude are re-encoded smaller. eBay still gets the originals.
export const AI_MAX_IMAGES = 12;
const AI_BUDGET_CHARS = 3_400_000;

function loadDataUrl(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Could not read a photo."));
    img.src = url;
  });
}

export async function fitImagesForAi<T extends { mediaType: string; data: string }>(
  imgs: T[]
): Promise<{ mediaType: string; data: string }[]> {
  const first = imgs.slice(0, AI_MAX_IMAGES).map((i) => ({ mediaType: i.mediaType, data: i.data }));
  const total = (list: { data: string }[]) => list.reduce((n, i) => n + i.data.length, 0);
  if (total(first) <= AI_BUDGET_CHARS) return first;
  for (const [dim, q] of [
    [896, 0.7],
    [768, 0.62],
    [640, 0.55],
    [512, 0.5],
  ] as const) {
    const out: { mediaType: string; data: string }[] = [];
    for (const i of first) {
      try {
        const img = await loadDataUrl(`data:${i.mediaType};base64,${i.data}`);
        out.push({ mediaType: "image/jpeg", data: drawToJpeg(img, dim, q).split(",")[1] });
      } catch {
        out.push(i);
      }
    }
    if (total(out) <= AI_BUDGET_CHARS) return out;
  }
  // Still heavy: drop photos from the end until it fits (cover + tags come first).
  const out = [...first];
  while (out.length > 4 && total(out) > AI_BUDGET_CHARS) out.pop();
  return out;
}

function drawToJpeg(
  src: ImageBitmap | HTMLImageElement,
  maxDim: number,
  quality: number
): string {
  const w = "width" in src ? src.width : 0;
  const h = "height" in src ? src.height : 0;
  const { width, height } = scaleDown(w, h, maxDim);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Could not process image.");
  ctx.drawImage(src, 0, 0, width, height);
  return canvas.toDataURL("image/jpeg", quality);
}

function scaleDown(w: number, h: number, max: number) {
  if (w <= max && h <= max) return { width: w, height: h };
  const ratio = Math.min(max / w, max / h);
  return { width: Math.round(w * ratio), height: Math.round(h * ratio) };
}

async function loadBitmap(file: File): Promise<ImageBitmap | HTMLImageElement> {
  if (typeof createImageBitmap === "function") {
    try {
      return await createImageBitmap(file);
    } catch {
      // Fall through to the <img> path (e.g. some HEIC/Safari cases).
    }
  }
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Could not read this image file."));
    };
    img.src = url;
  });
}
