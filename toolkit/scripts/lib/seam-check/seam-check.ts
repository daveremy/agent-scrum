// scripts/lib/seam-check/seam-check.ts: the seam check. Pure: file texts and pattern lists in, hits out. A hit names a file, a line and a pattern, never the matched value.
// Layer 1 (public): the shape patterns below plus an allow-list. Layer 2: the host's private exact values (one per line, matched case-insensitively) and personal-data path globs.
export type Hit = { file: string; line: number; name: string };
export type Allow = { name: string; glob: string; reason: string };
export type Input = { path: string; text: string };

export const SHAPES: { name: string; re: RegExp }[] = [
  { name: "email-address", re: /[\w.%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/ },
  { name: "chat-id", re: /chat_id\D{0,6}\d{9,10}(?!\d)/i },
  { name: "home-path", re: /\/(?:home|Users)\/[\w.-]+\// },
  { name: "tailnet-suffix", re: /\.ts\.net\b/ },
  { name: "cuid-id", re: /\bc(?=[a-z]*\d)[a-z0-9]{24}\b/ },
  { name: "project-id", re: /\b\d{6,}\b.*\b[a-z0-9][a-z0-9-]*\/[a-z0-9][a-z0-9-]*\b|\b[a-z0-9][a-z0-9-]*\/[a-z0-9][a-z0-9-]*\b.*\b\d{6,}\b/i },
];

// A bash `case` glob, as personal-data-paths.txt writes it: `*` matches any run including `/`, `?` one character.
const globRe = (g: string): RegExp => new RegExp(`^${g.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`);

/** One entry per line; blank lines and `#` comments skipped. An empty list throws: a pattern file with nothing in it checks nothing. */
export function parseList(text: string, what: string): string[] {
  const out = text.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  if (!out.length) throw new Error(`${what} has no entries`);
  return out;
}

/** Allow-list lines: `<pattern name>TAB<path glob>TAB<reason>`. A line without a reason, or naming no known pattern, throws. */
export function parseAllow(text: string): Allow[] {
  const known = new Set(SHAPES.map((s) => s.name));
  return text.split("\n").filter((l) => l.trim() && !l.startsWith("#")).map((l, i) => {
    const [name, glob, ...rest] = l.split("\t"), reason = rest.join("\t").trim();
    if (!known.has(name) || !glob?.trim() || !reason) throw new Error(`allow-list entry ${i + 1} needs a known pattern name, a path glob and a reason`);
    return { name, glob: glob.trim(), reason };
  });
}

export function scan(inputs: Input[], opts: { allow: Allow[]; values?: string[]; globs?: string[] }): Hit[] {
  const allow = opts.allow.map((a) => ({ name: a.name, re: globRe(a.glob) }));
  const personal = (opts.globs ?? []).map(globRe);
  const hits: Hit[] = [];
  for (const { path, text } of inputs) {
    if (personal.some((re) => re.test(path))) hits.push({ file: path, line: 1, name: "personal-path" });
    text.split("\n").forEach((line, i) => {
      const names = SHAPES.filter((s) => s.re.test(line) && !allow.some((a) => a.name === s.name && a.re.test(path))).map((s) => s.name);
      if ((opts.values ?? []).some((v) => line.toLowerCase().includes(v.toLowerCase()))) names.push("private-value");
      for (const name of names) hits.push({ file: path, line: i + 1, name });
    });
  }
  return hits;
}

/** The dry count: for each pattern, its hits and the files they are in. */
export function tally(hits: Hit[]): string[] {
  const names = [...new Set(hits.map((h) => h.name))].sort();
  return names.map((n) => `${n}: ${hits.filter((h) => h.name === n).length} in ${new Set(hits.filter((h) => h.name === n).map((h) => h.file)).size}`);
}
