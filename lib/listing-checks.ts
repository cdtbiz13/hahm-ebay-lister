// Checks and helpers for a written listing card:
//  • intake matching — rank the unlisted intake items against what the AI read
//    from the photos (brand, size, type words, color, gender)
//  • title / SKU / price warnings (Rule Set A + the minimum-price rule)
// Pure functions, no React — used by the listing card and the listing page.

import type { AwaitingItem } from "./intake-client";
import type { ListingResult } from "./types";
import { minimumPrice } from "./package";

// ── Sizes ────────────────────────────────────────────────────────────────────

/** "34 x 30", "34X30", "W34 L30" → "34x30"; "xl" → "XL"; "Size 9.5" → "9.5". */
export function normalizeSize(s: string | undefined | null): string {
  let t = String(s ?? "").trim();
  if (!t) return "";
  t = t.replace(/^(?:size|sz)\s*:?\s*/i, "");
  const wl = t.match(/^w\s*(\d{2})\s*[/ ,]*l\s*(\d{2})$/i);
  if (wl) return `${wl[1]}x${wl[2]}`;
  t = t.replace(/\s*[x×]\s*/gi, "x").replace(/\s+/g, " ");
  return /\d/.test(t) ? t.toLowerCase() : t.toUpperCase();
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Does the text show this (normalized) size as a whole token? */
export function textHasSize(text: string, size: string): boolean {
  if (!size) return true;
  const flat = text.replace(/\s*[x×]\s*(?=\d)/gi, "x");
  const re = new RegExp(`(^|[^\\w.])${escapeRe(size)}(?![\\w]|\\.\\d)`, "i");
  return re.test(flat);
}

// ── Intake matching ──────────────────────────────────────────────────────────

const STOP = new Set([
  "the", "and", "with", "for", "size", "sz", "nwt", "new", "pre", "owned", "used",
  "mens", "men", "womens", "women", "boys", "girls", "kids", "unisex", "youth",
]);

function words(s: string): string[] {
  return (s.toLowerCase().match(/[a-z0-9]+(?:'[a-z]+)?/g) ?? []).filter((w) => w.length >= 3 && !STOP.has(w));
}

function genderOf(s: string): string {
  const t = s.toLowerCase();
  if (/\b(womens|women's|women|ladies|misses|juniors)\b/.test(t)) return "w";
  if (/\b(boys|girls|kids|youth|toddler|baby|infant)\b/.test(t)) return "k";
  if (/\b(mens|men's|men)\b/.test(t)) return "m";
  if (/\bunisex\b/.test(t)) return "u";
  return "";
}

export interface IntakeMatch {
  item: AwaitingItem;
  score: number;
  sizeMatch: boolean;
}

/** Best intake items for this listing, best first (only real candidates). */
export function rankIntakeMatches(listing: ListingResult, items: AwaitingItem[], max = 3): IntakeMatch[] {
  const title = listing.title ?? "";
  const brand = (listing.brand ?? "").trim().toLowerCase();
  const lSize = normalizeSize(listing.size);
  const titleWords = new Set(words(`${title} ${listing.color ?? ""}`));
  const lGender = genderOf(`${title} ${listing.category ?? ""}`);

  const scored = items.map((item) => {
    const line = item.idLine ?? "";
    const lineLow = line.toLowerCase();
    let score = 0;
    if (brand && lineLow.includes(brand)) score += 3;
    const iSize = normalizeSize(item.size) || "";
    const sizeMatch = !!lSize && !!iSize && lSize === iSize;
    if (sizeMatch) score += 4;
    else if (lSize && iSize) score -= 2; // both sizes known and different
    else if (iSize && textHasSize(title, iSize)) score += 3;
    const iWords = new Set(words(line));
    for (const w of iWords) if (titleWords.has(w)) score += 1;
    const iGender = genderOf(line);
    if (lGender && iGender && lGender !== iGender && lGender !== "u" && iGender !== "u") score -= 3;
    return { item, score, sizeMatch };
  });

  return scored
    .filter((m) => m.score >= 4)
    .sort((a, b) => b.score - a.score || (a.item.tempId < b.item.tempId ? -1 : 1))
    .slice(0, max);
}

// ── Title cleanup ────────────────────────────────────────────────────────────

/** Rule Set A: "Sz", not "Size" — only when a size follows ("Plus Size" stays). */
export function fixSizeWord(title: string): string {
  return title.replace(/\bSize\b(?=\s+(?:\d|XX?[SL]\b|XXX?L\b|[SML]\b|OS\b|One\b))/gi, "Sz");
}

export function titleUsesSizeWord(title: string): boolean {
  return fixSizeWord(title) !== title;
}

// ── Card warnings ────────────────────────────────────────────────────────────

export const TEMP_ID_RE = /^\d{4}-\d{2,3}$/;

export interface CardWarningInput {
  listing: ListingResult;
  intakeSize?: string;
  intakeTempId?: string;
  isClothing: boolean;
}

export function cardWarnings({ listing, intakeSize, isClothing }: CardWarningInput): string[] {
  const out: string[] = [];
  const title = listing.title ?? "";

  // Size: intake vs title and vs the Size box.
  const iSize = normalizeSize(intakeSize);
  if (iSize) {
    const lSize = normalizeSize(listing.size);
    if (lSize && lSize !== iSize) {
      out.push(`Size box says ${listing.size} but intake had ${intakeSize}. Check the tag.`);
    } else if (title && !textHasSize(title, iSize)) {
      out.push(`Intake had size ${intakeSize}, but the title doesn't show it. Check the tag.`);
    }
  }

  // NWT in the title needs the New with tags condition.
  if (/\bNWT\b|\bnew with tags?\b/i.test(title) && listing.condition !== "NEW_WITH_TAGS") {
    out.push('Title says NWT but the condition isn\'t "New with tags". Fix one of them.');
  }

  // Clothing still carrying the temp ID instead of the sticker SKU.
  const label = (listing.custom_label ?? "").trim();
  if (isClothing && TEMP_ID_RE.test(label)) {
    out.push(`SKU is still the temp ID (${label}). Type the sticker SKU, e.g. BQ 2726.`);
  }

  return out;
}

// ── Title SEO checks (Rule Set A) ────────────────────────────────────────────

// Features buyers search for. If one shows in the item specifics or the
// description but not in the title, the title is likely leaving searches out.
const SEARCHED_FEATURES = [
  "Double Knee", "Carpenter", "Ripstop", "Cargo", "Relaxed Fit", "Loose Fit", "Slim Fit",
  "Skinny", "Bootcut", "Painter", "Bib", "Duck Canvas", "Sherpa Lined", "Fleece Lined",
  "Insulated", "Quilted", "Waterproof", "Gore-Tex", "Selvedge", "Flex",
];

/** Letter+number tag codes like WP811, QP801BK, WR640 (not sizes like 30X32 or 2XL). */
function styleCodesIn(text: string): string[] {
  return (text.match(/\b[A-Z0-9-]{4,}\b/g) ?? []).filter((t) => {
    const letters = (t.match(/[A-Z]/g) ?? []).length;
    const digits = (t.match(/\d/g) ?? []).length;
    return letters >= 2 && digits >= 2 && !/^\d+X\d+$/.test(t);
  });
}

export function titleSeoWarnings(listing: ListingResult): string[] {
  const out: string[] = [];
  const title = listing.title ?? "";
  if (!title) return out;

  const codes = styleCodesIn(title.slice(0, 50));
  if (codes.length) {
    out.push(
      `Style code ${codes.join(", ")} is in the first 50 characters. Move it to the end and put a searched word there instead.`
    );
  }

  const source = `${Object.values(listing.item_specifics ?? {}).join(" ")} ${listing.description ?? ""}`.toLowerCase();
  const titleLow = title.toLowerCase();
  const missing = SEARCHED_FEATURES.filter((f) => {
    const word = f.toLowerCase();
    const re = new RegExp(`\\b${word.replace(/[-\s]/g, "[-\\s]?")}\\b`);
    return re.test(source) && !re.test(titleLow);
  }).slice(0, 2);
  if (missing.length) {
    out.push(`"${missing.join('", "')}" is in the listing but not the title. Buyers search for it, so add it.`);
  }
  return out;
}

/** The 10% offer rule: auto-accept at 90% of the price must stay at or above the minimum. */
export function offerCheck(price: number, cost: number): { offer: number; floor: number } | null {
  if (!(price > 0) || !(cost > 0)) return null;
  const floor = minimumPrice(cost);
  const offer = Math.round(price * 0.9 * 100) / 100;
  return price >= floor && offer < floor ? { offer, floor } : null;
}
