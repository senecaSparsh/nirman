/** Largest single upload the app accepts. Cloudflare refuses request bodies over 100 MB on Free and Pro plans. */
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

export function uploadTooLarge(size: number): boolean {
  return size > MAX_UPLOAD_BYTES;
}
