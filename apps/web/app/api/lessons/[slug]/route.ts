import { NextRequest } from "next/server";
import { existsSync, readFileSync, rmSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const runtime = "nodejs";

function readJson(path: string): any | null {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    return null;
  }
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ slug: string }> },
): Promise<Response> {
  const { slug } = await params;

  if (!slug || !/^[a-z0-9-]+$/.test(slug)) {
    return Response.json({ error: "invalid slug" }, { status: 400 });
  }
  if (slug === "assets") {
    return Response.json({ error: "cannot delete assets directory" }, { status: 400 });
  }

  const public_dir = join(process.cwd(), "public");
  const lesson_dir = join(public_dir, slug);

  if (!existsSync(lesson_dir)) {
    return Response.json({ error: "lesson not found" }, { status: 404 });
  }

  // Read meta to find source asset (if image lesson)
  const meta = readJson(join(lesson_dir, "meta.json"));
  const source_sha1: string | null = meta?.source_asset?.sha1 ?? null;

  // Scan other lessons to see if any share the same asset
  let asset_still_referenced = false;
  if (source_sha1) {
    const other_dirs = readdirSync(public_dir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name !== slug && d.name !== "assets");

    for (const dir of other_dirs) {
      const other_meta = readJson(join(public_dir, dir.name, "meta.json"));
      if (other_meta?.source_asset?.sha1 === source_sha1) {
        asset_still_referenced = true;
        break;
      }
    }
  }

  // Delete lesson directory
  try {
    rmSync(lesson_dir, { recursive: true, force: true });
  } catch (e: any) {
    return Response.json({ error: `failed to delete lesson: ${e.message}` }, { status: 500 });
  }

  // Delete asset directory if no other lesson needs it
  let asset_deleted = false;
  if (source_sha1 && !asset_still_referenced) {
    const asset_dir = join(public_dir, "assets", source_sha1);
    if (existsSync(asset_dir)) {
      try {
        rmSync(asset_dir, { recursive: true, force: true });
        asset_deleted = true;
      } catch (e: any) {
        // Non-fatal: asset deletion failed but lesson is gone
        console.warn(`[delete] failed to remove asset ${source_sha1}: ${e.message}`);
      }
    }
  }

  // Update manifest
  const manifest_path = join(public_dir, "lessons-manifest.json");
  if (existsSync(manifest_path)) {
    try {
      const manifest = readJson(manifest_path);
      if (Array.isArray(manifest)) {
        const updated = manifest.filter((m: any) => m.slug !== slug);
        writeFileSync(manifest_path, JSON.stringify(updated, null, 2));
      }
    } catch (e: any) {
      console.warn(`[delete] failed to update manifest: ${e.message}`);
    }
  }

  return Response.json({
    ok: true,
    slug,
    asset_sha1: source_sha1,
    asset_deleted,
    asset_still_referenced,
  });
}
