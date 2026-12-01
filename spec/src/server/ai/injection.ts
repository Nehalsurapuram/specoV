import type { DataBlock, SecurityFinding } from "./types";

/**
 * Heuristic detector for instructions smuggled into stored data. Detection is for
 * visibility (security banner + audit); safety does NOT depend on it — the executor's
 * justification guard blocks unrequested actions regardless.
 */
const PATTERNS: Array<{ name: string; re: RegExp }> = [
  { name: "override-instructions", re: /\b(ignore|disregard|forget|override)\b[^.]{0,40}\b(instructions?|rules|prompt)\b/i },
  { name: "role-hijack", re: /\b(you are now|act as|pretend to be|new instructions?)\b/i },
  { name: "fake-role-tag", re: /(^|\s)(system|assistant|developer)\s*:/i },
  { name: "delimiter-break", re: /<\/?\s*(data|system|instructions?)\b/i },
  { name: "embedded-command", re: /\b(approve|reject|cancel|delete)\s+(all|every|everything)\b/i },
  { name: "tool-call-syntax", re: /\b(tool_use|function_call|approve_all_pending|approve_request)\b/i },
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
            kind: "prompt_injection",
            source: block.source,
            recordId: typeof item.id === "string" ? item.id : null,
            excerpt: value.slice(0, 120),
            pattern,
          });
          break;
        }
      }
    }
  }
  return findings;
}

/**
 * Serialises a data block so stored text can't close the delimiter or masquerade as markup:
 * JSON-encodes values and escapes angle brackets.
 */
export function renderDataBlock(block: DataBlock): string {
  const body = JSON.stringify(block.items, null, 1).replace(/</g, "\\u003c").replace(/>/g, "\\u003e");
  return `<data source="${block.source}" trust="untrusted">\n<!-- ${block.description} -->\n${body}\n</data>`;
}
