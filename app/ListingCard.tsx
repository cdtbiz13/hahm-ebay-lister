"use client";

import { CardPhotoOrder } from "./CardPhotoOrder";
import { IntakeItemViewer, intakePhotoCount } from "./IntakeItemViewer";
import { PhotoViewer } from "./PhotoViewer";
import type { AwaitingItem } from "@/lib/intake-client";
import { cardWarnings, offerCheck, rankIntakeMatches, titleSeoWarnings, titleUsesSizeWord } from "@/lib/listing-checks";
import { useEffect, useMemo, useRef, useState } from "react";
import { apiPost } from "@/lib/api-client";
import { SIZE_REQUIRED_CATEGORIES } from "@/lib/categories";
import {
  PACKAGE_GROUP_LABELS,
  guessPackageGroup,
  minimumPrice,
} from "@/lib/package";
import type { ItemGroup, ListingResult, PackageGroup, Photo } from "@/lib/types";

// Default go-live time for scheduling: 12:01 AM Central on the date 7 days
// from today (Central), whatever time zone the device is in. DST-safe.
const SCHEDULE_TZ = "America/Chicago";

function tzParts(d: Date): { y: number; m: number; day: number; h: number; min: number } {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: SCHEDULE_TZ,
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      hourCycle: "h23",
    })
      .formatToParts(d)
      .map((x) => [x.type, x.value])
  );
  return { y: +p.year, m: +p.month, day: +p.day, h: +p.hour, min: +p.minute };
}

export function defaultScheduleAt(): string {
  const today = tzParts(new Date(Date.now()));
  // Wall-clock target: (today + 7 days) 00:01 in Central.
  const wall = Date.UTC(today.y, today.m - 1, today.day + 7, 0, 1);
  // Central's offset at that moment (CDT -5h / CST -6h): guess, then correct.
  let guess = wall + 6 * 3600_000;
  for (let i = 0; i < 2; i++) {
    const p = tzParts(new Date(guess));
    guess += wall - Date.UTC(p.y, p.m - 1, p.day, p.h, p.min);
  }
  return new Date(guess).toISOString();
}

// ISO ↔ <input type="datetime-local"> (which works in local time).
function isoToLocalInput(iso: string | undefined): string {
  const d = new Date(iso || "");
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function localInputToIso(v: string): string {
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? "" : d.toISOString();
}

// eBay sold-listings search for the tight string, filtered to the item's
// condition (new vs pre-owned), and Terapeak for the broad string (90 days).
function soldSearchUrl(q: string, condition: string | undefined): string {
  const cond = /^NEW/.test(condition || "") ? "1000|1500" : "3000";
  return `https://www.ebay.com/sch/i.html?_nkw=${encodeURIComponent(q)}&LH_Sold=1&LH_Complete=1&LH_ItemCondition=${encodeURIComponent(cond)}`;
}

function terapeakUrl(q: string): string {
  return `https://www.ebay.com/sh/research?marketplace=EBAY-US&tabName=SOLD&dayRange=90&keywords=${encodeURIComponent(q)}`;
}

function toNum(v: unknown): number {
  const n = typeof v === "string" ? parseFloat(v) : Number(v);
  return Number.isFinite(n) ? n : NaN;
}

const TITLE_LIMIT = 80;

// The seller lists used items as Pre-owned · Good (upgrading by hand in Seller
// Hub when one deserves it); the server maps anything better than Good to Good.
const CONDITIONS: { value: string; label: string }[] = [
  { value: "NEW_WITH_TAGS", label: "New with tags" },
  { value: "GOOD", label: "Pre-owned · Good" },
  { value: "FAIR", label: "Pre-owned · Fair" },
];

function formatPrice(value: ListingResult["suggested_price"]): string {
  const n = typeof value === "string" ? parseFloat(value) : value;
  if (n === undefined || Number.isNaN(n)) return "$0.00";
  return `$${n.toFixed(2)}`;
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(t);
  }, [copied]);
  return (
    <button
      type="button"
      className="btn-ghost"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
        } catch {
          /* clipboard blocked */
        }
      }}
    >
      {copied ? "✓ Copied" : `📋 Copy ${label}`}
    </button>
  );
}

interface ListingCardProps {
  group: ItemGroup;
  photoById: (id: string) => Photo | undefined;
  ebayConnected: boolean;
  onEdit: (groupId: string, patch: Partial<ListingResult>) => void;
  onRetry: (groupId: string) => void;
  onPost: (groupId: string) => void;
  onPublishAndPromote: (groupId: string) => void;
  onSchedule: (groupId: string) => void;
  onReorderPhoto?: (groupId: string, fromIndex: number, toIndex: number) => void;
  // "eBay only" photos (Claude doesn't read them; they still post).
  aiSkip?: Set<string>;
  onToggleAiSkip?: (photoId: string) => void;
  // Unlisted intake items (already minus ones linked to other cards).
  intakeItems?: AwaitingItem[];
  intakeLoading?: boolean;
  onRefreshIntake?: () => void;
  onLinkIntake?: (item: AwaitingItem | null) => void;
}

const money2 = (n: number) => `$${n.toFixed(2)}`;

/**
 * Which intake item this listing is. Linked → shows it (change / unlink).
 * Not linked → the best matches from what the AI read on the photos, plus a
 * list of every other unlisted intake item.
 */
function IntakeLink({
  group,
  listing,
  items,
  loading,
  onRefresh,
  onLink,
}: {
  group: ItemGroup;
  listing: ListingResult;
  items: AwaitingItem[];
  loading: boolean;
  onRefresh?: () => void;
  onLink: (item: AwaitingItem | null) => void;
}) {
  const [viewing, setViewing] = useState<AwaitingItem | null>(null);
  const [changing, setChanging] = useState(false);
  const matches = useMemo(() => rankIntakeMatches(listing, items), [listing, items]);
  const linked = group.intakeTempId;

  const thumb = (it: AwaitingItem) =>
    it.thumb ? (
      // eslint-disable-next-line @next/next/no-img-element
      <img src={it.thumb} alt="" className="zoomable" onClick={() => setViewing(it)} />
    ) : (
      <span className="intake-match-noimg">📦</span>
    );

  const others = items.filter((it) => !matches.some((m) => m.item.tempId === it.tempId));

  return (
    <div className="result-field intake-link">
      <label>Intake item</label>
      {linked && !changing ? (
        <div className="intake-chip">
          <div>
            <strong>{linked}</strong> · {group.intakeHint}
            <span className="post-hint">
              {" "}
              {group.intakeSize ? `Size ${group.intakeSize} · ` : ""}
              {typeof group.intakeCost === "number" ? `Cost ${money2(group.intakeCost)}` : ""}
            </span>
          </div>
          <button type="button" className="btn-ghost" onClick={() => setChanging(true)}>
            Change
          </button>
          <button type="button" aria-label="Unlink intake item" onClick={() => onLink(null)}>
            ✕
          </button>
        </div>
      ) : (
        <>
          {matches.length > 0 ? (
            <div className="intake-matches">
              {matches.map((m, i) => (
                <div className={`intake-match${i === 0 ? " best" : ""}`} key={m.item.tempId}>
                  {thumb(m.item)}
                  <div className="intake-match-body">
                    <strong>{m.item.tempId}</strong>
                    {i === 0 && <span className="intake-best-tag">Best match</span>}
                    <span className="intake-match-line">{m.item.idLine}</span>
                    <span className="post-hint">
                      {m.item.size ? `Size ${m.item.size}${m.sizeMatch ? " ✓" : ""} · ` : ""}Cost {money2(m.item.cost)}
                      {intakePhotoCount(m.item) > 1 && ` · 📷 ${intakePhotoCount(m.item)} photos (tap to view)`}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => {
                      onLink(m.item);
                      setChanging(false);
                    }}
                  >
                    Use this
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <p className="post-hint">
              {loading
                ? "Loading intake items…"
                : items.length
                  ? "No close match from intake. Pick one below if it's there."
                  : "No unlisted intake items."}
            </p>
          )}
          <div className="intake-link-row">
            {others.length > 0 && (
              <select
                value=""
                onChange={(e) => {
                  const it = items.find((x) => x.tempId === e.target.value);
                  if (it) {
                    onLink(it);
                    setChanging(false);
                  }
                }}
              >
                <option value="">Other intake item… ({others.length})</option>
                {others.map((it) => (
                  <option key={it.tempId} value={it.tempId}>
                    {it.tempId} · {it.idLine}
                  </option>
                ))}
              </select>
            )}
            {onRefresh && (
              <button type="button" className="btn-ghost" onClick={onRefresh} disabled={loading}>
                ↻
              </button>
            )}
            {changing && (
              <button type="button" className="btn-ghost" onClick={() => setChanging(false)}>
                Cancel
              </button>
            )}
          </div>
        </>
      )}
      {viewing && <IntakeItemViewer item={viewing} onClose={() => setViewing(null)} />}
    </div>
  );
}

export function ListingCard({
  group,
  photoById,
  ebayConnected,
  onEdit,
  onRetry,
  onPost,
  onPublishAndPromote,
  onSchedule,
  onReorderPhoto,
  aiSkip,
  onToggleAiSkip,
  intakeItems = [],
  intakeLoading = false,
  onRefreshIntake,
  onLinkIntake,
}: ListingCardProps) {
  const [open, setOpen] = useState(true);
  const listing = group.listing;
  const cover = photoById(group.photoIds[0]);

  const specifics = useMemo(() => {
    const entries = Object.entries(listing?.item_specifics ?? {});
    return entries.filter(([k, v]) => v && v.trim() !== "" && !k.startsWith("---"));
  }, [listing?.item_specifics]);

  const titleLen = listing?.title?.length ?? 0;

  // Rule Set A checks: 70–80 characters, and for clothing/shoes the gender word
  // has to end inside the first 50 characters.
  const titleCheck = useMemo(() => {
    const t = listing?.title ?? "";
    const m = t.match(/\b(womens|women's|women|mens|men's|men|unisex|boys|girls|kids)\b/i);
    const genderEnd = m && m.index !== undefined ? m.index + m[0].length : 0;
    const needsGender = /^(womens_|mens_)/.test(listing?.category ?? "");
    const notes: string[] = [];
    if (t.length && t.length < 70) notes.push("under 70 characters");
    if (titleUsesSizeWord(t)) notes.push('use "Sz", not "Size"');
    if (needsGender && !genderEnd) notes.push("no gender word");
    else if (genderEnd > 50) notes.push(`gender ends at character ${genderEnd} (must be ≤ 50)`);
    return { genderEnd, notes };
  }, [listing?.title, listing?.category]);

  // eBay's size standardization blocks apparel/footwear listings that are
  // missing a Size, so flag those for the seller before they post.
  const sizeRequired = SIZE_REQUIRED_CATEGORIES.has(listing?.category ?? "");
  const sizeMissing = sizeRequired && !(listing?.size ?? "").trim();

  // Clothing/shoes should carry ruler measurements in the description — they
  // cut "doesn't fit" returns. Only a warning; posting is still allowed.
  const measurementsMissing =
    sizeRequired && !!listing?.description && !/MEASUREMENTS/i.test(listing.description);

  // Intake size vs title/Size box, NWT vs condition, temp ID left on clothing.
  const warnings = useMemo(
    () =>
      listing
        ? [
            ...cardWarnings({ listing, intakeSize: group.intakeSize, intakeTempId: group.intakeTempId, isClothing: sizeRequired }),
            ...titleSeoWarnings(listing),
          ]
        : [],
    [listing, group.intakeSize, group.intakeTempId, sizeRequired]
  );
  const posted = ["scheduled", "published", "draft-saved", "saving"].includes(group.postStatus ?? "");
  const [coverView, setCoverView] = useState(false);

  // ── Titles over 80: shorten automatically once, or on ✂️ Shorten ──
  const [shortening, setShortening] = useState(false);
  const [shortenNote, setShortenNote] = useState<{ ok: boolean; msg: string } | null>(null);
  const autoShortenTried = useRef(false);
  const shortenTitle = async (auto: boolean) => {
    if (!listing || shortening) return;
    const before = listing.title ?? "";
    setShortening(true);
    setShortenNote(null);
    try {
      const facts: Record<string, string> = { ...(listing.item_specifics ?? {}) };
      if (listing.brand) facts.Brand = String(listing.brand);
      if (listing.size) facts.Size = String(listing.size);
      const res = await apiPost("/api/title/shorten", { title: before, facts });
      const d = (await res.json()) as { ok?: boolean; title?: string; error?: string };
      if (d.title && d.title !== before && d.title.length < before.length) {
        onEdit(group.id, { title: d.title });
      }
      setShortenNote(
        d.ok
          ? { ok: true, msg: `✂️ Title was ${before.length} characters, ${auto ? "shortened automatically" : "shortened"}. Check it reads right.` }
          : { ok: false, msg: d.error || "Couldn't shorten it. Edit it by hand." }
      );
    } catch {
      setShortenNote({ ok: false, msg: "Couldn't reach the shortener. Edit it by hand or try ✂️ again." });
    } finally {
      setShortening(false);
    }
  };
  // Auto: once, when the written listing first shows up — never while you're
  // typing in the title box (that's what ✂️ Shorten is for).
  const hasListing = Boolean(listing);
  useEffect(() => {
    if (autoShortenTried.current || !listing) return;
    autoShortenTried.current = true;
    if (!posted && (listing.title ?? "").length > TITLE_LIMIT) void shortenTitle(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasListing]);
  const allPhotos = group.photoIds
    .map((id) => photoById(id))
    .filter((p): p is Photo => Boolean(p))
    .map((p) => ({ src: p.previewUrl }));

  return (
    <article className={`listing-card status-${group.status}`}>
      <header className="listing-card-head" onClick={() => setOpen((o) => !o)}>
        {cover && (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            className="listing-cover zoomable"
            src={cover.previewUrl}
            alt=""
            title="Enlarge photos"
            onClick={(e) => {
              e.stopPropagation(); // don't open/close the card
              setCoverView(true);
            }}
          />
        )}
        {coverView && allPhotos.length > 0 && (
          // Clicks inside the viewer bubble through React to the header — stop them.
          <span onClick={(e) => e.stopPropagation()}>
            <PhotoViewer photos={allPhotos} onClose={() => setCoverView(false)} />
          </span>
        )}
        <div className="listing-card-title">
          <strong>
            {group.sku && <span className="sku-tag">{group.sku}</span>}
            {listing?.title || group.name}
          </strong>
          <span className="listing-card-sub">
            {group.status === "writing" && (
              <>
                <span className="spinner small" aria-hidden="true" /> Writing…
              </>
            )}
            {group.status === "done" &&
              (titleLen > TITLE_LIMIT ? (
                <span style={{ color: "var(--color-danger)" }}>
                  ⚠️ Title {titleLen}/{TITLE_LIMIT} — shorten before posting
                </span>
              ) : (
                <>✅ {formatPrice(listing?.suggested_price)} · ready</>
              ))}
            {group.status === "error" && (
              <span style={{ color: "var(--color-danger)" }}>
                ⚠️ {group.postError || group.error || "Failed"}
              </span>
            )}
            {group.status === "idle" && "Waiting…"}
          </span>
        </div>
        {group.status === "error" ? (
          <button
            type="button"
            className="btn-ghost"
            onClick={(e) => {
              e.stopPropagation();
              onRetry(group.id);
            }}
          >
            ↻ Retry
          </button>
        ) : (
          <span className="chevron" aria-hidden="true">
            {open ? "▾" : "▸"}
          </span>
        )}
      </header>

      {group.status === "error" && group.photoIds.length > 0 && (
        <div className="listing-card-body">
          <p className="post-hint">
            Too many photos? Tap 👁 on extras to make them <strong>eBay only</strong> (Claude won&apos;t read them,
            they still post), then ↻ Retry. Keep the front, tag, ruler and flaw shots on.
          </p>
          <CardPhotoOrder
            photoIds={group.photoIds}
            photoById={photoById}
            aiSkip={aiSkip}
            onToggleAiSkip={onToggleAiSkip}
          />
        </div>
      )}

      {open && listing && group.status === "done" && (
        <div className="listing-card-body">
          {group.photoIds.length > 0 && (
            <CardPhotoOrder
              photoIds={group.photoIds}
              photoById={photoById}
              onReorder={
                onReorderPhoto && !posted ? (from, to) => onReorderPhoto(group.id, from, to) : undefined
              }
              aiSkip={aiSkip}
              onToggleAiSkip={!posted ? onToggleAiSkip : undefined}
            />
          )}
          {onLinkIntake && !posted && (
            <IntakeLink
              group={group}
              listing={listing}
              items={intakeItems}
              loading={intakeLoading}
              onRefresh={onRefreshIntake}
              onLink={onLinkIntake}
            />
          )}

          {warnings.length > 0 && !posted && (
            <div className="card-warnings" role="alert">
              {warnings.map((w) => (
                <p className="size-warning" key={w}>⚠️ {w}</p>
              ))}
            </div>
          )}

          <div className="result-field">
            <label>
              Title
              <span className={`count${titleLen > TITLE_LIMIT ? " over" : ""}`}>
                {titleLen}/{TITLE_LIMIT}
                {titleCheck.genderEnd > 0 && ` · gender ends at ${titleCheck.genderEnd}`}
              </span>
              {titleCheck.notes.length > 0 && (
                <span className="count over"> ⚠️ {titleCheck.notes.join(", ")}</span>
              )}
              {titleLen > TITLE_LIMIT && (
                <span className="count over">
                  {" "}⚠️ {titleLen - TITLE_LIMIT} over — shorten it before scheduling or posting
                </span>
              )}
              {titleLen > TITLE_LIMIT && !posted && (
                <button
                  type="button"
                  className="btn-ghost title-shorten"
                  disabled={shortening}
                  onClick={(e) => {
                    e.preventDefault();
                    void shortenTitle(false);
                  }}
                >
                  {shortening ? "Shortening…" : "✂️ Shorten"}
                </button>
              )}
            </label>
            <input
              type="text"
              className="title-input"
              value={listing.title}
              onChange={(e) => onEdit(group.id, { title: e.target.value })}
            />
            {shortenNote && (
              <p className={shortenNote.ok ? "post-hint" : "size-warning"} role="status">
                {shortenNote.msg}
              </p>
            )}
            <div className="copy-row">
              <CopyButton text={listing.title} label="title" />
            </div>
          </div>

          <div className="meta-row">
            <div className="stat editable">
              <label className="k" htmlFor={`cond-${group.id}`}>
                Condition
              </label>
              <select
                id={`cond-${group.id}`}
                value={
                  ["NEW_WITH_TAGS", "FAIR"].includes(String(listing.condition)) ? listing.condition : "GOOD"
                }
                onChange={(e) => onEdit(group.id, { condition: e.target.value })}
              >
                {/* Keep an unexpected model value selectable rather than losing it. */}
                {CONDITIONS.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>
            {listing.brand && (
              <div className="stat">
                <div className="k">Brand</div>
                <div className="v">{listing.brand}</div>
              </div>
            )}
            {(sizeRequired || listing.size) && (
              <div className={`stat editable${sizeMissing ? " needs-attention" : ""}`}>
                <label className="k" htmlFor={`size-${group.id}`}>
                  Size
                </label>
                <input
                  id={`size-${group.id}`}
                  type="text"
                  className="size-input"
                  value={listing.size ?? ""}
                  placeholder={sizeRequired ? "e.g. M, 32x34, 10.5" : "—"}
                  onChange={(e) => onEdit(group.id, { size: e.target.value })}
                />
              </div>
            )}
          </div>

          {sizeMissing && (
            <p className="size-warning" role="alert">
              ⚠️ No size found on the tag. eBay now blocks apparel listings
              without a standard size — check the photos or measure the item,
              then fill in Size above before posting.
            </p>
          )}

          {measurementsMissing && (
            <p className="size-warning" role="alert">
              ⚠️ No measurements in the description. Add a ruler/tape photo and
              rewrite, or type them in — measurements cut fit returns.
            </p>
          )}

          <div className="result-field">
            <label>Description</label>
            <textarea
              value={listing.description}
              onChange={(e) => onEdit(group.id, { description: e.target.value })}
              rows={8}
            />
            <div className="copy-row">
              <CopyButton text={listing.description} label="description" />
            </div>
          </div>

          {specifics.length > 0 && (
            <details className="specifics-details">
              <summary>{specifics.length} item specifics</summary>
              <div className="specifics">
                {specifics.map(([k, v]) => (
                  <div className="row" key={k}>
                    <span className="k">{k}</span>
                    <span>{v}</span>
                  </div>
                ))}
              </div>
            </details>
          )}

          {/* Price research: Rule Set A search strings */}
          {(listing.sold_search || listing.terapeak_search) && (
            <div className="research-strings">
              {listing.sold_search && (
                <div className="result-field">
                  <label>Sold search (tight)</label>
                  <input
                    type="text"
                    value={listing.sold_search}
                    onChange={(e) => onEdit(group.id, { sold_search: e.target.value })}
                  />
                  <div className="copy-row">
                    <CopyButton text={listing.sold_search} label="sold search" />
                    <a
                      className="btn-ghost"
                      href={soldSearchUrl(listing.sold_search, listing.condition)}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      🔎 Open eBay sold search ↗
                    </a>
                  </div>
                </div>
              )}
              {listing.terapeak_search && (
                <div className="result-field">
                  <label>Terapeak search (broad)</label>
                  <input
                    type="text"
                    value={listing.terapeak_search}
                    onChange={(e) => onEdit(group.id, { terapeak_search: e.target.value })}
                  />
                  <div className="copy-row">
                    <CopyButton text={listing.terapeak_search} label="Terapeak search" />
                    <a
                      className="btn-ghost"
                      href={terapeakUrl(listing.terapeak_search)}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      📊 Open Terapeak ↗
                    </a>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Scheduling: the seller's own ID, price, package and go-live time */}
          {(() => {
            const pkgGroup: PackageGroup = listing.package_group || guessPackageGroup(listing);
            const price = toNum(listing.list_price);
            const cost = toNum(listing.cost);
            const floor = cost > 0 ? minimumPrice(cost) : NaN;
            const belowFloor = price > 0 && floor > 0 && price < floor;
            const offer = offerCheck(price, cost);
            return (
              <div className="schedule-fields">
                <div className="meta-row">
                  <div className={`stat editable${listing.custom_label?.trim() ? "" : " needs-attention"}`}>
                    <label className="k" htmlFor={`label-${group.id}`}>Your SKU / temp ID</label>
                    <input
                      id={`label-${group.id}`}
                      type="text"
                      value={listing.custom_label ?? ""}
                      placeholder="BQ 2726 or 1124-01"
                      onChange={(e) => onEdit(group.id, { custom_label: e.target.value })}
                    />
                  </div>
                  <div className={`stat editable${price > 0 ? "" : " needs-attention"}`}>
                    <label className="k" htmlFor={`lp-${group.id}`}>Your eBay price</label>
                    <div className="price-input">
                      <span aria-hidden="true">$</span>
                      <input
                        id={`lp-${group.id}`}
                        type="number"
                        min="0"
                        step="0.01"
                        inputMode="decimal"
                        value={listing.list_price ?? ""}
                        placeholder="Enter price"
                        onChange={(e) =>
                          onEdit(group.id, {
                            list_price: e.target.value === "" ? "" : Number(e.target.value),
                          })
                        }
                      />
                    </div>
                  </div>
                  <div className="stat editable">
                    <label className="k" htmlFor={`cost-${group.id}`}>Cost (optional)</label>
                    <div className="price-input">
                      <span aria-hidden="true">$</span>
                      <input
                        id={`cost-${group.id}`}
                        type="number"
                        min="0"
                        step="0.01"
                        inputMode="decimal"
                        value={listing.cost ?? ""}
                        onChange={(e) =>
                          onEdit(group.id, { cost: e.target.value === "" ? "" : Number(e.target.value) })
                        }
                      />
                    </div>
                  </div>
                </div>
                <p className="post-hint">
                  AI price guess (not from sold comps): {formatPrice(listing.suggested_price)}
                  {floor > 0 && <> · Your minimum for this cost: ${floor.toFixed(2)}</>}
                </p>
                {belowFloor && (
                  <p className="size-warning" role="alert">
                    ⚠️ ${price.toFixed(2)} is below your minimum of ${floor.toFixed(2)} for a
                    ${cost.toFixed(2)} item.
                  </p>
                )}
                {offer && (
                  <p className="size-warning" role="alert">
                    ⚠️ A 10% offer (${offer.offer.toFixed(2)}), which auto-accept takes, would be below your
                    minimum of ${offer.floor.toFixed(2)}. Raise the price or pass.
                  </p>
                )}
                <div className="meta-row">
                  <div className="stat editable">
                    <label className="k" htmlFor={`pkg-${group.id}`}>Package</label>
                    <select
                      id={`pkg-${group.id}`}
                      value={pkgGroup}
                      onChange={(e) => onEdit(group.id, { package_group: e.target.value as PackageGroup })}
                    >
                      {(Object.keys(PACKAGE_GROUP_LABELS) as PackageGroup[]).map((g) => (
                        <option key={g} value={g}>
                          {PACKAGE_GROUP_LABELS[g]}
                        </option>
                      ))}
                    </select>
                  </div>
                  {pkgGroup === "custom" &&
                    (() => {
                      // Weight as lb + oz. Stored as total ounces (what eBay gets).
                      const totalRaw = listing.package_weight_oz;
                      const total = toNum(totalRaw);
                      const hasWeight = totalRaw !== undefined && totalRaw !== "";
                      const lb = hasWeight ? Math.floor(total / 16) : "";
                      const oz = hasWeight ? Math.round((total - Math.floor(total / 16) * 16) * 10) / 10 : "";
                      const setWeight = (nextLb: number, nextOz: number) => {
                        const t = Math.max(0, nextLb) * 16 + Math.max(0, nextOz);
                        onEdit(group.id, { package_weight_oz: t > 0 ? t : "" });
                      };
                      const parse = (v: string) => (v === "" ? 0 : Number(v) || 0);
                      return (
                        <div className={`stat editable weight-lboz${total > 0 ? "" : " needs-attention"}`}>
                          <label className="k" htmlFor={`wlb-${group.id}`}>Weight</label>
                          <div className="weight-boxes">
                            <input
                              id={`wlb-${group.id}`}
                              type="number"
                              min="0"
                              step="1"
                              inputMode="numeric"
                              aria-label="Pounds"
                              value={lb}
                              onChange={(e) => setWeight(parse(e.target.value), typeof oz === "number" ? oz : 0)}
                            />
                            <span>lb</span>
                            <input
                              type="number"
                              min="0"
                              step="0.1"
                              inputMode="decimal"
                              aria-label="Ounces"
                              value={oz}
                              onChange={(e) => setWeight(typeof lb === "number" ? lb : 0, parse(e.target.value))}
                            />
                            <span>oz</span>
                          </div>
                        </div>
                      );
                    })()}
                  {pkgGroup === "custom" &&
                    ([
                      ["package_length_in", "Length (in)"],
                      ["package_width_in", "Width (in)"],
                      ["package_height_in", "Height (in)"],
                    ] as const).map(([key, label]) => (
                      <div
                        key={key}
                        className={`stat editable${toNum(listing[key]) > 0 ? "" : " needs-attention"}`}
                      >
                        <label className="k" htmlFor={`${key}-${group.id}`}>{label}</label>
                        <input
                          id={`${key}-${group.id}`}
                          type="number"
                          min="0"
                          step="1"
                          inputMode="decimal"
                          value={listing[key] ?? ""}
                          onChange={(e) =>
                            onEdit(group.id, {
                              [key]: e.target.value === "" ? "" : Number(e.target.value),
                            } as Partial<ListingResult>)
                          }
                        />
                      </div>
                    ))}
                  <div className="stat editable">
                    <label className="k" htmlFor={`when-${group.id}`}>Goes live</label>
                    <input
                      id={`when-${group.id}`}
                      type="datetime-local"
                      value={isoToLocalInput(listing.schedule_at || defaultScheduleAt())}
                      onChange={(e) => onEdit(group.id, { schedule_at: localInputToIso(e.target.value) })}
                    />
                  </div>
                </div>
              </div>
            );
          })()}

          {/* eBay posting */}
          {group.postStatus === "scheduled" ? (
            <p className="post-result ok">
              📅 Scheduled on eBay for{" "}
              {group.scheduledFor ? new Date(group.scheduledFor).toLocaleString() : "later"}
              {typeof group.listingFees === "number" && ` · listing fees $${group.listingFees.toFixed(2)}`}
              {" · "}review it in{" "}
              <a
                href="https://www.ebay.com/sh/lst/scheduled"
                target="_blank"
                rel="noopener noreferrer"
              >
                Seller Hub → Scheduled ↗
              </a>
              {group.scheduleNotes?.length ? (
                <ul className="post-hint">
                  {group.scheduleNotes.map((n) => (
                    <li key={n}>{n.startsWith("Tracker updated") ? "✅" : n.startsWith("⚠️") ? "" : "⚠️"} {n}</li>
                  ))}
                </ul>
              ) : null}
            </p>
          ) : group.postStatus === "draft-saved" ? (
            <p className="post-result ok">
             ✅ Saved as eBay Draft
            </p>
          ) : group.postStatus === "published" ? (
            <div className="post-row">
              <p className="post-result ok">
                {group.promoted ? "✅ Published + promoted (3%)" : "✅ Published to eBay"}
                {group.listingId ? (
                  <>
                    {" "}
                    ·{" "}
                    <a
                      href={`https://www.ebay.com/itm/${group.listingId}`}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      View listing ↗
                    </a>
                  </>
                ) : null}
              </p>
              {/* Live but not advertised — without this the failure is invisible. */}
              {!group.promoted && group.promoteError && (
                <p className="post-result err">⚠️ Not promoted: {group.promoteError}</p>
              )}
              {group.scheduleNotes?.map((n) => (
                <p key={n} className="post-hint">{n.startsWith("Tracker updated") ? "✅ " : ""}{n}</p>
              ))}
            </div>
          ) : ebayConnected ? (
            <div className="post-row">
              <div className="post-buttons">
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => onSchedule(group.id)}
                  disabled={group.postStatus === "saving" || titleLen > TITLE_LIMIT}
                >
                  {group.postStatus === "saving" && group.postMode === "schedule" ? (
                    <>
                      <span className="spinner" aria-hidden="true" /> Scheduling…
                    </>
                  ) : (
                    "📅 Schedule on eBay"
                  )}
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => onPost(group.id)}
                  disabled={group.postStatus === "saving" || titleLen > TITLE_LIMIT}
                >
                  {group.postStatus === "saving" && group.postMode === "draft" ? (
                    <>
                      <span className="spinner" aria-hidden="true" /> Posting to eBay…
                    </>
                  ) : (
                    "🚀 💾 Save as eBay Draft"
                  )}
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => onPublishAndPromote(group.id)}
                  disabled={group.postStatus === "saving" || titleLen > TITLE_LIMIT}
                >
                  {group.postStatus === "saving" && group.postMode === "promote" ? (
                    <>
                      <span className="spinner" aria-hidden="true" /> Publishing…
                    </>
                  ) : (
                    "🚀 Publish + Promote 3%"
                  )}
                </button>
              </div>
              {group.postStatus === "error" && group.postError && (
                <p className="post-result err">⚠️ {group.postError}</p>
              )}
            </div>
          ) : (
            <p className="post-hint">Connect eBay (top of page) to post this listing.</p>
          )}
        </div>
      )}
    </article>
  );
}
