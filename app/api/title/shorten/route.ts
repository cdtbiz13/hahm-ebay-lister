import { NextRequest, NextResponse } from "next/server";
import { getClient, parseModelReply, anthropicAuthError } from "@/lib/anthropic";
import { guardApiRequest, safeErrorResponse } from "@/lib/api-guard";

export const maxDuration = 120;

// Rewrites an eBay title that's over 80 characters, under the seller's Rule
// Set A. The model can't count characters reliably, so the length is checked
// here and the model gets up to three tries with the real count fed back.
const MODEL = "claude-sonnet-5-5";
const LIMIT = 80;
const MAX_TRIES = 3;

const RULES = `Rewrite this eBay title so it is 70–80 characters (never over 80), following the seller's title rules:
• Keep, in this order inside the first 50 characters: Brand, product type or model name (only a model name buyers search for, like Dickies 874 or Levi's 501), gender/department (Mens, Womens, Boys, Girls, Kids, Unisex) if the item has one, then ONE searched feature (e.g. Double Knee, Carpenter, Ripstop, Waterproof, Night Vision) or the color.
• The tail (51–80): size (as "Sz" + size, or a size like 34x30), then style codes, color, material and secondary details.
• To get under 80: drop filler and repeated ideas first, then the least-searched secondary descriptors. Never drop brand, item type, gender or size. Never add words that aren't in the original or the item facts.
• No condition words, hype, quotes or extra punctuation. Use "Sz", not "Size".
Reply with ONLY this JSON: {"title": "..."}`;

export async function POST(req: NextRequest) {
  const denied = guardApiRequest(req);
  if (denied) return denied;
  let body: { title?: string; facts?: Record<string, string> };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid request body." }, { status: 400 });
  }
  const original = typeof body.title === "string" ? body.title.trim().slice(0, 300) : "";
  if (!original) return NextResponse.json({ ok: false, error: "No title to shorten." }, { status: 400 });
  if (original.length <= LIMIT) return NextResponse.json({ ok: true, title: original, tries: 0 });

  const facts = Object.entries(body.facts ?? {})
    .filter(([, v]) => typeof v === "string" && v.trim())
    .slice(0, 25)
    .map(([k, v]) => `${k}: ${String(v).slice(0, 80)}`)
    .join("\n");

  try {
    let best = original;
    let feedback = "";
    for (let i = 0; i < MAX_TRIES; i++) {
      const resp = await getClient().messages.create({
        model: MODEL,
        max_tokens: 600,
        messages: [
          {
            role: "user",
            content: `${RULES}\n\nOriginal title (${original.length} characters):\n${original}\n\nItem facts:\n${facts || "(none)"}${feedback}`,
          },
        ],
      });
      const out = parseModelReply<{ title?: string }>(resp, "title/shorten");
      const t = (out.title ?? "").replace(/\s+/g, " ").trim();
      if (t && t.length <= LIMIT) return NextResponse.json({ ok: true, title: t, tries: i + 1 });
      if (t && t.length < best.length) best = t;
      feedback = `\n\nYour last answer was ${t.length} characters: "${t}". That is over 80 — cut it further.`;
    }
    return NextResponse.json({ ok: false, title: best, error: "Couldn't get it under 80 — shorten it by hand." });
  } catch (e) {
    const auth = anthropicAuthError(e);
    if (auth) return NextResponse.json({ ok: false, error: auth.message }, { status: auth.status });
    return safeErrorResponse("title/shorten", e, "Couldn't shorten the title.");
  }
}
