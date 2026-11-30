/**
 * Verify the actual file content via magic bytes (file signatures).
 * This prevents an attacker from uploading a disallowed file type
 * (e.g. an HTML file with embedded scripts) by simply setting a
 * spoofed Content-Type header like "image/jpeg".
 *
 * Returns the detected MIME type based on the file's magic bytes,
 * or null if the signature doesn't match any allowed type.
 */
export function detectMimeType(bytes: Uint8Array): string | null {
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
      bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return "image/png";
  // GIF: 47 49 46 38 (37/39)
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return "image/gif";
  // WebP: RIFF....WEBP
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
      bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return "image/webp";
  // HEIC/HEIF: "ftyp" box at offset 4, major brand at offset 8 (iPhone's default photo format)
  if (bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) {
    const brand = String.fromCharCode(bytes[8]!, bytes[9]!, bytes[10]!, bytes[11]!);
    if (["heic", "heix", "hevc", "hevx", "heim", "heis"].includes(brand)) return "image/heic";
    if (["mif1", "msf1"].includes(brand)) return "image/heif";
  }
  // PDF: 25 50 44 46
  if (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) return "application/pdf";
  // ZIP: 50 4B 03 04 (also covers .docx, .xlsx, .pptx, .odt, .ods, .odp — all ZIP-based)
  if (bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 0x03 || bytes[2] === 0x05) &&
      (bytes[3] === 0x04 || bytes[3] === 0x06 || bytes[3] === 0x07 || bytes[3] === 0x08)) return "application/zip";
  // RAR: 52 61 72 21 1A 07
  if (bytes[0] === 0x52 && bytes[1] === 0x61 && bytes[2] === 0x72 && bytes[3] === 0x21 &&
      bytes[4] === 0x1a && bytes[5] === 0x07) return "application/x-rar-compressed";
  // 7z: 37 7A BC AF 27 1C
  if (bytes[0] === 0x37 && bytes[1] === 0x7a && bytes[2] === 0xbc && bytes[3] === 0xaf &&
      bytes[4] === 0x27 && bytes[5] === 0x1c) return "application/x-7z-compressed";
  // OLE2 (old MS Office: .doc, .xls, .ppt): D0 CF 11 E0 A1 B1 1A E1
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0 &&
      bytes[4] === 0xa1 && bytes[5] === 0xb1 && bytes[6] === 0x1a && bytes[7] === 0xe1) return "application/msword";
  // Plain text — check for printable ASCII or UTF-8 BOM
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return "text/plain"; // UTF-8 BOM
  // Check first 512 bytes are printable text (ASCII 9-13, 32-126)
  let isText = true;
  for (let i = 0; i < Math.min(bytes.length, 512); i++) {
    const b = bytes[i]!;
    if (!((b >= 0x09 && b <= 0x0d) || (b >= 0x20 && b <= 0x7e) || b >= 0x80)) {
      isText = false;
      break;
    }
  }
  if (isText && bytes.length > 0) return "text/plain";
  return null;
}
