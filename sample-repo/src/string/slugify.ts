/**
 * Convert a short title into a URL-safe slug.
 *
 * This implementation is intentionally incomplete so the workflow has
 * something real to fix.
 */
export function slugify(input: string): string {
  const slug = input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

  return slug || "untitled";
}
