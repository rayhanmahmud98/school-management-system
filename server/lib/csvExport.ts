/**
 * Neutralizes CSV formula injection (CWE-1236) and applies RFC 4180 quoting.
 */
export function formatCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let text =
    value instanceof Date
      ? value.toISOString()
      : typeof value === 'object'
        ? JSON.stringify(value)
        : String(value);
  if (/^[=+\-@\t\r]/.test(text)) {
    text = `'${text}`;
  }
  if (/[",\n\r]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export function buildCsv(
  headers: ReadonlyArray<string>,
  rows: ReadonlyArray<Record<string, unknown>>,
  keys: ReadonlyArray<string>,
): string {
  const headerLine = headers.map(formatCsvCell).join(',');
  const dataLines = rows.map((row) => keys.map((key) => formatCsvCell(row[key])).join(','));
  return [headerLine, ...dataLines].join('\r\n');
}
