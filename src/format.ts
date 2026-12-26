import type { Signal } from "./scan.js";
export const formatJson = (data: unknown) => JSON.stringify(data, null, 2);
function cell(value: unknown) {
  let text = String(value ?? "");
  if (typeof value === "string" && /^(?:\s*[=+@-]|[\t\r\n])/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}
export function formatCsv<T extends object>(
  rows: readonly T[],
  columns = Object.keys(rows[0] ?? {}),
) {
  return [
    columns.map(cell).join(","),
    ...rows.map((row) => columns.map((k) => cell(row[k as keyof T])).join(",")),
  ].join("\r\n");
}
export function formatTable(rows: readonly Signal[]) {
  if (!rows.length) return "No matching signals";
  const columns = [
    "exchange",
    "market",
    "timeframe",
    "name",
    "direction",
    "entry",
    "stop",
    "target",
    "rvol",
    "zScore",
    "alignment",
    "consensus",
    "score",
  ] as const;
  const lines = [
    columns,
    ...rows.map((row) =>
      columns.map((k) => {
        const value = row[k];
        return typeof value === "number" ? String(+value.toPrecision(7)) : (value ?? "-");
      }),
    ),
  ];
  const widths = columns.map((_, i) => Math.max(...lines.map((row) => row[i].length)));
  return lines
    .map((row) =>
      row
        .map((v, i) => v.padEnd(widths[i]))
        .join("  ")
        .trimEnd(),
    )
    .join("\n");
}
