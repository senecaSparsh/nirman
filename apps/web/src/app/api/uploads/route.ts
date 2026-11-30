import { NextRequest } from "next/server";
import { writeFile, unlink, mkdir, stat } from "node:fs/promises";
import { join, isAbsolute } from "node:path";
import { randomUUID } from "node:crypto";
import { prisma } from "@nirman/db";
import { apiHandler, getActingRole, getCompany, json, requirePermission, requireUser } from "@/lib/server";
import { PERM } from "@/lib/roles";
import { detectMimeType } from "@/lib/file-signature";

// Files are stored OUTSIDE public/ so they are not served as static assets.
// Access is mediated by GET /api/uploads/[id] which checks auth + company ownership.
// Honor the UPLOAD_DIR env var (set in docker-compose.yml — VPS/Coolify mount
// a persistent volume there). Hosts without a mounted volume get ephemeral
// storage — uploads vanish on redeploy, so always mount UPLOAD_DIR.
const UPLOAD_DIR = process.env.UPLOAD_DIR
  ? (isAbsolute(process.env.UPLOAD_DIR) ? process.env.UPLOAD_DIR : join(process.cwd(), process.env.UPLOAD_DIR))
  : join(process.cwd(), "storage", "uploads");
const MAX_SIZE = 25 * 1024 * 1024; // 25 MB

// Strict allow-list of MIME types. We do NOT allow:
//   - application/octet-stream (catch-all that bypasses the allow-list)
//   - text/html, text/javascript (stored XSS when served from the app origin)
//   - application/json (can be rendered as HTML in some browsers)
//   - SVG (can carry embedded <script>)
const ALLOWED_MIME_TYPES = new Set([
  // Images
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
  "image/heic",
  "image/heif",
  // Documents
  "application/pdf",
  // Office
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.oasis.opendocument.spreadsheet",
  "application/vnd.oasis.opendocument.text",
  "application/vnd.oasis.opendocument.presentation",
  "application/msword",
  "application/vnd.ms-powerpoint",
  // Archives
  "application/zip",
  "application/x-zip-compressed",
  "application/vnd.rar",
  "application/x-rar-compressed",
  "application/x-7z-compressed",
  // Plain text (explicit — NOT text/html or text/javascript)
  "text/plain",
  "text/csv",
  "application/csv",
]);

function isAllowed(mime: string): boolean {
  return ALLOWED_MIME_TYPES.has(mime.toLowerCase());
}

/**
 * Map a detected magic-byte MIME type to a broader category for validation.
 * ZIP-based Office formats (docx, xlsx, etc.) all share the ZIP signature,
 * so we accept the ZIP signature as valid for Office documents.
 */
function isAllowedByMagicBytes(detectedMime: string | null, claimedMime: string): boolean {
  if (!detectedMime) return false;
  // Direct match
  if (isAllowed(detectedMime)) return true;
  // ZIP signature covers: zip, docx, xlsx, pptx, odt, ods, odp
  if (detectedMime === "application/zip") {
    const zipBasedTypes = new Set([
      "application/zip", "application/x-zip-compressed",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      "application/vnd.oasis.opendocument.spreadsheet",
      "application/vnd.oasis.opendocument.text",
      "application/vnd.oasis.opendocument.presentation",
    ]);
    return zipBasedTypes.has(claimedMime.toLowerCase());
  }
  // OLE2 signature covers: doc, xls, ppt
  if (detectedMime === "application/msword") {
    const oleTypes = new Set([
      "application/msword",
      "application/vnd.ms-excel",
      "application/vnd.ms-powerpoint",
    ]);
    return oleTypes.has(claimedMime.toLowerCase());
  }
  return false;
}

/** Sanitize a filename: strip path components, replace unsafe chars. */
function sanitize(name: string): string {
  const base = name.replace(/^.*[\\/]/, "");
  return base.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 180) || "file";
}

/**
 * POST /api/uploads  (multipart/form-data, field name: "file")
 * Stores the file on disk in storage/uploads/ (outside public/) and
 * creates an Upload record tracking ownership. Returns the auth-gated URL
 * (/api/uploads/<id>) + metadata.
 */
export const POST = apiHandler(async (req: NextRequest) => {
  const user = await requireUser();
  const company = await getCompany(); // may be a synthetic company in AUTH_BYPASS
  let formData: FormData;
  try {
    formData = await req.formData();
  } catch {
    return json({ error: "Invalid form data. Expected multipart/form-data with a 'file' field." }, { status: 400 });
  }
  const file = formData.get("file");
  if (!(file instanceof File)) {
    return json({ error: "No file provided (field name must be 'file')." }, { status: 400 });
  }
  if (file.size === 0) {
    return json({ error: "File is empty." }, { status: 400 });
  }
  if (file.size > MAX_SIZE) {
    return json({ error: `File too large (max ${Math.round(MAX_SIZE / 1024 / 1024)} MB).` }, { status: 413 });
  }
  const mime = (file.type || "application/octet-stream").toLowerCase();
  if (!isAllowed(mime)) {
    return json({ error: `File type "${mime}" is not allowed. If you need this file type, contact your administrator.` }, { status: 415 });
  }

  // Ensure upload dir exists
  try { await stat(UPLOAD_DIR); } catch { await mkdir(UPLOAD_DIR, { recursive: true }); }

  const uuid = randomUUID();
  const safeName = sanitize(file.name);
  const storedName = `${uuid}-${safeName}`;
  const filePath = join(UPLOAD_DIR, storedName);
  const bytes = new Uint8Array(await file.arrayBuffer());

  // Verify actual file content via magic bytes — don't trust the browser's
  // Content-Type header, which can be spoofed to bypass the MIME allow-list.
  const detectedMime = detectMimeType(bytes);
  if (!isAllowedByMagicBytes(detectedMime, mime)) {
    return json({
      error: `File content does not match the claimed type "${mime}". Detected: ${detectedMime ?? "unknown"}. This may be a spoofed upload.`,
    }, { status: 415 });
  }

  await writeFile(filePath, bytes);

  // Create the Upload record for ownership tracking + auth-gated serving.
  const upload = await prisma.upload.create({
    data: {
      storedName,
      originalName: file.name,
      mimeType: mime,
      size: file.size,
      url: "", // placeholder — set below after we have the id
      companyId: company.id,
      uploadedById: user.id,
    },
  });

  // Update the url to the auth-gated endpoint.
  const url = `/api/uploads/${upload.id}`;
  await prisma.upload.update({ where: { id: upload.id }, data: { url } });

  return json({
    url,
    fileName: file.name, // original name (for display)
    mimeType: mime,
    size: file.size,
    uploadId: upload.id,
  }, { status: 201 });
});

/**
 * DELETE /api/uploads?id=<uploadId>
 * Removes a file from disk + deletes the Upload record.
 * Only the uploader or a company admin can delete.
 */
export const DELETE = apiHandler(async (req: NextRequest) => {
  const user = await requireUser();
  const company = await getCompany();
  const uploadId = req.nextUrl.searchParams.get("id");
  if (!uploadId) {
    return json({ error: "Upload id is required." }, { status: 400 });
  }

  const upload = await prisma.upload.findUnique({ where: { id: uploadId } });
  if (!upload) {
    return json({ error: "Upload not found." }, { status: 404 });
  }

  // Authorization: uploader or company admin can delete.
  const isUploader = upload.uploadedById === user.id;
  const actingRole = await getActingRole();
  const isCompanyAdmin =
    upload.companyId === company.id &&
    (actingRole === "OWNER" || actingRole === "ADMIN" || actingRole === "DEVELOPER");
  // COMPANY_MANAGE is resolved against the ACTIVE company — it can only
  // authorize deleting files that belong to it, not another company's.
  const sameCompany = upload.companyId === company.id;
  const hasManagePerm = sameCompany &&
    (await requirePermission(PERM.COMPANY_MANAGE).then(() => true).catch(() => false));
  if (!isUploader && !isCompanyAdmin && !hasManagePerm) {
    return json({ error: "Forbidden — you can only delete your own uploads." }, { status: 403 });
  }

  // Remove from disk (best-effort) + delete the record.
  const filePath = join(UPLOAD_DIR, upload.storedName);
  try {
    await unlink(filePath);
  } catch {
    // Already deleted or never existed — treat as success
  }
  await prisma.upload.delete({ where: { id: uploadId } });
  return json({ ok: true });
});
