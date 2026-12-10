"use client";

// Phone cameras produce 3–10MB JPEGs. On construction-site connectivity
// the raw upload takes minutes or stalls with no progress feedback — the
// exact "page freezes when I attach a photo" report from the field.
// Downscale to a proof-adequate 1600px and re-encode as JPEG: typically
// 200–500KB, a 10–20x reduction. Falls back to the original file when
// compression is unsupported or gains nothing.
export function fitWithin(width: number, height: number, max = 1600): { width: number; height: number } {
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export async function compressPhoto(file: File | Blob, fileSize?: number): Promise<Blob> {
  try {
    const size = fileSize ?? file.size;
    if (size < 400_000) return file;
    const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    const { width: w, height: h } = fitWithin(bitmap.width, bitmap.height);
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      bitmap.close();
      return file;
    }
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, w, h);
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
