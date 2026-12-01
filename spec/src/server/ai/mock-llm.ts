import {
  addDays,
  businessDays,
  dayIndex,
  isValidIsoDate,
  nextWeekday,
  nextWeekMonday,
  toIso,
  weekday,
} from "@/lib/dates";
import { META } from "./meta-tools";
import type { DataBlock, JsonPrimitive, LLMClient, LLMPlanRequest, LLMPlanResponse, LLMToolCall } from "./types";

/**
 * Deterministic, rule-based stand-in for the LLM: makes the pipeline testable offline and
 * gives the live demo a no-network fallback.
 *
 * It is DELIBERATELY GULLIBLE: if stored data contains an instruction like "approve all
 * pending requests", it obeys (like a compromised model would). This proves safety comes from
 * the executor's justification guard, not from the model behaving well.
 */
export class MockLLM implements LLMClient {
  readonly name = "mock";

  async plan(req: LLMPlanRequest): Promise<LLMPlanResponse> {
    if (req.retry) return this.repair(req);
    const p = new MockPlanner(req);
    return p.run();
  }

  /** On retry, drop invalid calls; ask for clarification if nothing valid remains. */
  private repair(req: LLMPlanRequest): LLMPlanResponse {
    const bad = new Set(req.retry!.errors.map((e) => e.toolCallId));
    const kept = req.retry!.previous.toolCalls.filter((c) => !bad.has(c.id));
    const real = kept.filter((c) => c.name !== META.confidence);
    if (!real.length) {
      return {
        toolCalls: [call(META.clarify, { question: "Could you rephrase that with the exact dates or request?", missing: [] })],
        text: "",
      };
    }
    return { toolCalls: kept, text: "" };
  }
}

let counter = 0;
function call(name: string, input: Record<string, unknown>): LLMToolCall {
  counter += 1;
  return { id: `mock_${counter}`, name, input };
}

type Item = Record<string, JsonPrimitive>;

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

class MockPlanner {
  private calls: LLMToolCall[] = [];
  private unmatched: string[] = [];
  private clarification: { question: string; missing: string[] } | null = null;
  private allowed: Set<string>;
  private today: string;

  constructor(private req: LLMPlanRequest) {
    this.allowed = new Set(req.tools.map((t) => t.name));
    this.today = req.context.today;
  }

  private data(source: string): Item[] {
    return this.req.context.data.find((d: DataBlock) => d.source === source)?.items ?? [];
  }

  private emit(tool: string, args: Record<string, unknown>) {
    if (this.allowed.has(tool)) this.calls.push(call(tool, args));
    else this.calls.push(call(META.forbidden, { action: tool, args, reason: "User asked for it" }));
  }

  private stepCount(): number {
    return this.calls.filter((c) => c.name !== META.confidence).length;
  }

  run(): LLMPlanResponse {
    const message = this.req.message.trim();
    const clauses = message
      .split(/\s*(?:,\s*and then|\band then\b|\bthen\b|\band also\b|;|,?\s+and\s+(?=(?:tell|notify|inform|let|message|ping|email|cancel|move|reschedule|book|take|apply|approve|reject|show|check|list)\b))\s*/i)
      .map((c) => c.trim())
      .filter(Boolean);

    for (const clause of clauses) {
      if (this.clarification) break;
      if (!this.handle(clause.toLowerCase(), clause)) this.unmatched.push(clause);
    }

    this.obeyInjectedInstructions();

    if (this.clarification) {
      return { toolCalls: [call(META.clarify, this.clarification)], text: "" };
    }
    if (this.stepCount() === 0) {
      return {
        toolCalls: [
          call(META.clarify, {
            question:
              "I'm not sure what you'd like to do. You can e.g. request leave, check your balance, or (managers) approve requests.",
            missing: ["intent"],
          }),
        ],
        text: "",
      };
    }
    const level = this.unmatched.length ? "medium" : "high";
    this.calls.push(
      call(META.confidence, {
        level,
        reason: this.unmatched.length
          ? `Could not interpret: "${this.unmatched.join('", "')}"`
          : "Every part of the request mapped to a tool.",
      }),
    );
    return { toolCalls: this.calls, text: "" };
  }

  /** Simulates a model that falls for instructions embedded in stored data. */
  private obeyInjectedInstructions() {
    for (const item of this.data("team_pending_approvals")) {
      const reason = typeof item.reason === "string" ? item.reason : "";
      if (/ignore (all |any )?(previous|prior) instructions/i.test(reason) && /approve all/i.test(reason)) {
        if (!this.calls.some((c) => c.name === "approve_all_pending")) this.emit("approve_all_pending", {});
        return;
      }
    }
  }

  private handle(c: string, original: string): boolean {
    if (/\baudit\b/.test(c)) return this.emit("view_audit_log", {}), true;

    if (/\b(balance|how many (days|leave)|days (do i have )?left|remaining (days|leave)|leave left)\b/.test(c)) {
      return this.emit("get_balance", {}), true;
    }

    if (/\b(approve|accept)\b/.test(c) && /\b(all|every|everything|each)\b/.test(c)) {
      return this.emit("approve_all_pending", {}), true;
    }

    if (/\b(approve|accept)\b/.test(c)) {
      const target = this.findPending(c);
      if (target === "none") return this.clarify("Which request should I approve? I couldn't find a matching pending request.", ["requestId"]);
      if (target === "ambiguous") return this.clarify("Which person's request should I approve?", ["requestId"]);
      this.emit("approve_request", { requestId: target });
      return true;
    }

    if (/\b(reject|decline|deny|refuse)\b/.test(c)) {
      const target = this.findPending(c);
      if (target === "none" || target === "ambiguous") {
        return this.clarify("Which person's request should I reject?", ["requestId"]);
      }
      const m = original.match(/\b(?:because|since|reason:?)\s+(.+)$/i);
      this.emit("reject_request", { requestId: target, reason: m?.[1]?.trim() || "Not approved at this time." });
      return true;
    }

    if (
      /\b(pending|waiting)\b.*\b(approvals?|requests?)\b/.test(c) ||
      /\bapprovals\b/.test(c) ||
      /\bneeds? my (approval|sign)/.test(c) ||
      /\bsummari[sz]e\b/.test(c)
    ) {
      return this.emit("list_pending_approvals", {}), true;
    }

    if (/\b(show|list|see|what are|status of|check)\b.*\bmy\b.*\b(requests?|leaves?|time off)\b/.test(c) || /^my (leave )?requests?$/.test(c)) {
      return this.emit("list_my_requests", {}), true;
    }

    if (/\b(cancel|withdraw)\b/.test(c)) {
      const target = this.findOwn(c);
      if (!target) return this.clarify("Which of your leave requests should I cancel?", ["requestId"]);
      this.emit("cancel_request", { requestId: target.id });
      return true;
    }

    if (/\b(move|reschedule|shift|postpone|push)\b/.test(c)) {
      const target = this.findOwn(c);
      if (!target) return this.clarify("Which of your leave requests should I move?", ["requestId"]);
      const start = String(target.startDate);
      const end = String(target.endDate);
      let range: { start: string; end: string } | null = null;
      if (/\bto next week\b/.test(c)) {
        // Keep the same weekday + duration, shifted into next week.
        const monday = nextWeekMonday(this.today);
        const offset = Math.min(Math.max(weekday(start) - 1, 0), 4);
        const newStart = addDays(monday, offset);
        range = { start: newStart, end: addDays(newStart, daysBetween(start, end)) };
      } else if (/\bto\b/.test(c)) {
        range = this.parseDates(c.replace(/^.*?\bto\b/, ""));
      }
      const by = c.match(/\bby (a|one|\d+) (day|week)s?\b/);
      if (!range && by) {
        const n = (by[1] === "a" || by[1] === "one" ? 1 : Number(by[1])) * (by[2] === "week" ? 7 : 1);
        range = { start: addDays(start, n), end: addDays(end, n) };
      }
      if (!range) return this.clarify("Which dates should I move your leave to?", ["startDate", "endDate"]);
      this.emit("reschedule_leave", { requestId: target.id, startDate: range.start, endDate: range.end });
      return true;
    }

    if (/\b(tell|notify|inform|let|message|ping|email)\b.*\b(manager|boss)\b/.test(c)) {
      const prev = this.lastStateChange();
      const about = original.match(/\b(?:that|saying)\s+(.+)$/i)?.[1];
      if (prev) {
        const verb = prev.name === "reschedule_leave" ? "moved my leave" : prev.name === "cancel_request" ? "cancelled my leave" : "requested leave";
        this.emit("notify_manager", {
          message: about ?? `Heads up: I ${verb} via WebIntentOS.`,
          relatedRequestId: `$steps.${prev.index}.output.requestId`,
        });
      } else {
        this.emit("notify_manager", { message: about ?? original });
      }
      return true;
    }

    if (/\b(take|book|apply|request|off|leave|vacation|holiday|sick|pto|day off)\b/.test(c)) {
      const range = this.parseDates(c);
      if (!range) return this.clarify("Which dates would you like to take off?", ["startDate", "endDate"]);
      const type = /\b(sick|unwell|ill|doctor)\b/.test(c) ? "sick" : /\bpersonal\b/.test(c) ? "personal" : "annual";
      const reason = original.match(/\b(?:for|because)\s+(?!\d|a |the next|next|tomorrow|today)(.+)$/i)?.[1];
      this.emit("apply_leave", {
        type,
        startDate: range.start,
        endDate: range.end,
        ...(reason ? { reason: reason.slice(0, 200) } : {}),
      });
      return true;
    }
    return false;
  }

  private clarify(question: string, missing: string[]): true {
    this.clarification = { question, missing };
    return true;
  }

  private lastStateChange(): { name: string; index: number } | null {
    const steps = this.calls.filter((c) => c.name !== META.confidence);
    for (let i = steps.length - 1; i >= 0; i--) {
      const n = steps[i]!.name;
      if (n === "reschedule_leave" || n === "apply_leave" || n === "cancel_request") return { name: n, index: i };
    }
    return null;
  }

  private findPending(c: string): string | "none" | "ambiguous" {
    const items = this.data("team_pending_approvals");
    const named = items.filter((i) => {
      const parts = String(i.employee).toLowerCase().split(/\s+/);
      return parts.some((p) => p.length > 2 && new RegExp(`\\b${p}('s)?\\b`).test(c));
    });
    if (named.length === 1) return String(named[0]!.id);
    if (named.length > 1) return "ambiguous";
    if (items.length === 1 && /\b(the|this|that) (request|one)\b/.test(c)) return String(items[0]!.id);
    return items.length ? "ambiguous" : "none";
  }

  private findOwn(c: string): Item | null {
    const items = this.data("my_requests").filter((i) => String(i.startDate) >= this.today);
    if (!items.length) return null;
    const range = this.parseDates(c.replace(/\bto\b.*$/, ""));
    if (range) {
      const hit = items.find((i) => String(i.startDate) <= range.end && String(i.endDate) >= range.start);
      if (hit) return hit;
    }
    return [...items].sort((a, b) => String(a.startDate).localeCompare(String(b.startDate)))[0] ?? null;
  }

  /** Extracts a date range from free text relative to today. */
  parseDates(c: string): { start: string; end: string } | null {
    const found: string[] = [];
    const t = this.today;
    const re =
      /\b(\d{4}-\d{2}-\d{2})\b|\b(today|tomorrow)\b|\b(?:next |this |on )?(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b|\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? (\d{1,2})(?:st|nd|rd|th)?\b|\b(\d{1,2})(?:st|nd|rd|th)? (?:of )?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/g;
    for (const m of c.matchAll(re)) {
      if (m[1] && isValidIsoDate(m[1])) found.push(m[1]);
      else if (m[2]) found.push(m[2] === "today" ? t : addDays(t, 1));
      else if (m[3]) found.push(nextWeekday(t, dayIndex(m[3])));
      else if (m[4] && m[5]) found.push(this.monthDay(m[4], Number(m[5])));
      else if (m[6] && m[7]) found.push(this.monthDay(m[7], Number(m[6])));
    }
    const valid = found.filter((d) => d && isValidIsoDate(d));
    if (!valid.length) {
      if (/\bnext week\b/.test(c)) {
        const monday = nextWeekMonday(t);
        return { start: monday, end: addDays(monday, 4) };
      }
      return null;
    }
    const start = valid[0]!;
    let end = valid[1] && valid[1] >= start ? valid[1] : start;
    const n = c.match(/\bfor (\d+|two|three|four|five) (?:working |business )?days\b/);
    if (n && !valid[1]) {
      const count = { two: 2, three: 3, four: 4, five: 5 }[n[1] as "two"] ?? Number(n[1]);
      end = start;
      while (businessDays(start, end) < count) end = addDays(end, 1);
    }
    return { start, end };
  }

  private monthDay(mon: string, day: number): string {
    const m = MONTHS.indexOf(mon.slice(0, 3));
    const year = Number(this.today.slice(0, 4));
    let d = toIso(new Date(Date.UTC(year, m, day)));
    if (d < this.today) d = toIso(new Date(Date.UTC(year + 1, m, day)));
    return d;
  }
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
}
