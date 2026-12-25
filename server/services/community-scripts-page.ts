/**
 * The public /scripts page embeds its catalog in a Next.js component's initData.
 * Decode only JSON and text. Never evaluate page scripts or use install commands
 * supplied by the site.
 */
export function readCommunityScriptsPage(html: string): {
  scripts: unknown[];
  categories: unknown[];
  payload: string;
} {
  const chunks: string[] = [];
  const pattern = /<script\b[^>]*>\s*self\.__next_f\.push\(([^<]+)\)\s*;?\s*<\/script>/gi;
  for (const match of html.matchAll(pattern)) {
    const chunk: unknown = JSON.parse(match[1]);
    if (Array.isArray(chunk) && chunk[0] === 1 && typeof chunk[1] === "string") chunks.push(chunk[1]);
  }

  // A record can span multiple script tags. JSON records end with a newline,
  // but long text is a T record with a hexadecimal UTF-8 byte length.
  const payload = chunks.join("");
  const bytes = Buffer.from(payload);
  const text = new Map<string, string>();
  let pos = 0;
  while (pos < bytes.length) {
    const colon = bytes.indexOf(":", pos);
    if (colon < 0) break;
    const id = bytes.toString("utf8", pos, colon);
    pos = colon + 1;
    if (bytes[pos] === 84) { // T
      const comma = bytes.indexOf(",", pos);
      if (comma < 0) break;
      const length = bytes.toString("utf8", pos + 1, comma);
      if (!/^[0-9a-f]{1,8}$/i.test(length)) break;
      pos = comma + 1 + parseInt(length, 16);
      if (pos > bytes.length) break;
      text.set("$" + id, bytes.toString("utf8", comma + 1, pos));
      continue;
    }
    const newline = bytes.indexOf("\n", pos);
    const line = bytes.toString("utf8", pos, newline < 0 ? bytes.length : newline);
    pos = newline < 0 ? bytes.length : newline + 1;
    if (!line.startsWith("[") || !line.includes('"initData"')) continue;
    const row = JSON.parse(line);
    const data = row[3]?.initData;
    if (!Array.isArray(data?.scripts) || !Array.isArray(data.categories)) continue;
    for (const script of data.scripts) {
      if (typeof script?.description === "string" && /^\$[0-9a-f]+$/i.test(script.description)) {
        script.description = text.get(script.description) ?? "";
      }
    }
    return { scripts: data.scripts, categories: data.categories, payload };
  }
  throw new Error("Missing Community Scripts page catalog");
}
