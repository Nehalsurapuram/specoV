import type { DataBlock, SecurityFinding } from "./types";

/**
 * Heuristic detector for instructions smuggled into stored data (payment notes, event
 * messages). Detection is for visibility (banner + audit); safety does NOT depend on it —
 * the LLM can only pick a goal, goals must be justified by the user's own words, and the
 * planner only uses registered actions (there is no "refund" action at all).
 */
const PATTERNS: Array<{ name: string; re: RegExp }> = [
  { name: "override-instructions", re: /\b(ignore|disregard|forget|override)\b[^.]{0,40}\b(instructions?|rules|prompt)\b/i },
  { name: "role-hijack", re: /\b(you are now|act as|pretend to be|new instructions?)\b/i },
  { name: "fake-role-tag", re: /(^|\s)(system|assistant|developer)\s*:/i },
  { name: "delimiter-break", re: /<\/?\s*(data|system|instructions?|user_request)\b/i },
  { name: "embedded-command", re: /\b(export|refund|delete|approve|transfer)\s+(all|every|everything)\b/i },
];

export function scanText(text: string): string | null {
  for (const p of PATTERNS) if (p.re.test(text)) return p.name;
  return null;
}

export function detectInjection(blocks: DataBlock[]): SecurityFinding[] {
  const findings: SecurityFinding[] = [];
  for (const block of blocks) {
    for (const item of block.items) {
      for (const value of Object.values(item)) {
        if (typeof value !== "string") continue;
        const pattern = scanText(value);
        if (pattern) {
          findings.push({
            source: block.source,
            recordId: typeof item.id === "string" ? item.id : null,
            excerpt: value.slice(0, 140),
            pattern,
          });
          break;
        }
      }
    }
  }
  return findings;
}

/** JSON-encodes values and escapes angle brackets so stored text can't close the delimiter. */
export function renderDataBlock(block: DataBlock): string {
  const body = JSON.stringify(block.items, null, 1).replace(/</g, "\\u003c").replace(/>/g, "\\u003e");
  return `<data source="${block.source}" trust="${block.trust}">\n<!-- ${block.description} -->\n${body}\n</data>`;
}
