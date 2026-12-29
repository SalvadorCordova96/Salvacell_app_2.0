export function csvCell(value: unknown): string {
  const text = value == null ? "" : String(value);
  const safe = typeof value === "string" && /^[\u0000-\u0020]*[=+\-@]/.test(text) ? `'${text}` : text;
  return `"${safe.replace(/"/g, '""')}"`;
}
