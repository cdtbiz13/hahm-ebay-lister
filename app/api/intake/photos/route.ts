import { NextRequest, NextResponse } from "next/server";
import { guardApiRequest } from "@/lib/api-guard";
import { getIntakePhotos, saveIntakePhotos } from "@/lib/intake";
import { intakeError } from "@/lib/intake-route";

// Tag + extra intake photos, kept out of the list call so it stays fast.
//   { action: "get", tempId }                → { full, tag, extra }
//   { action: "save", tempId, tag?, extra? } → saves them on the App Intake row
export async function POST(req: NextRequest) {
  const denied = guardApiRequest(req);
  if (denied) return denied;
  let body: { action?: string; tempId?: string; tag?: string; extra?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid request body." }, { status: 400 });
  }
  const tempId = typeof body.tempId === "string" ? body.tempId.trim() : "";
  if (!tempId) return NextResponse.json({ ok: false, error: "Missing temp ID." }, { status: 400 });
  const img = (v: unknown) => (typeof v === "string" && v.startsWith("data:image/") ? v : undefined);
  try {
    if (body.action === "save") {
      await saveIntakePhotos(tempId, { tag: img(body.tag), extra: img(body.extra) });
      return NextResponse.json({ ok: true });
    }
    return NextResponse.json({ ok: true, photos: await getIntakePhotos(tempId) });
  } catch (e) {
    return intakeError("intake/photos", e);
  }
}
