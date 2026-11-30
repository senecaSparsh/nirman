"use client";

// Phone cameras produce 3–10MB JPEGs. On construction-site connectivity
// the raw upload takes minutes or stalls with no progress feedback — the
// exact "page freezes when I attach a photo" report from the field.
// Downscale to a proof-adequate 1600px and re-encode as JPEG: typically
// 200–500KB, a 10–20x reduction. Falls back to the original file when
// compression is unsupported or gains nothing.
export async function compressPhoto(file: File | Blob, fileSize?: number): Promise<Blob> {
  try {
    const size = fileSize ?? file.size;
    if (size < 400_000) return file;
    const bitmap = await createImageBitmap(file);
    const MAX = 1600;
    const scale = Math.min(1, MAX / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    ctx.drawImage(bitmap, 0, 0, w, h);
    bitmap.close();
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", 0.82)
    );
    if (!blob || blob.size >= size) return file;
    return blob;
  } catch {
    return file;
  }
}
