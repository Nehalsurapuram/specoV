import { addDays, isValidIsoDate, lastMonth, thisMonth } from "@/lib/dates";
import { GOALS } from "@/lib/goals";
import { META } from "./meta";
import type { IntentRequest, LLMClient, LLMResponse, LLMToolCall } from "./types";

/**
 * Deterministic rule-based stand-in for the LLM: offline tests, evals and a no-network demo
 * fallback. It resolves "these"/"this payment"/"last month" from the provided state, exactly
 * like the real model is instructed to.
 *
 * It is DELIBERATELY GULLIBLE: if untrusted payment data says to export everything, it also
 * proposes that goal (like a compromised model would). The goal-justification guard in
 * intent.ts must reject it — that's what the injection tests prove.
 */
export class MockLLM implements LLMClient {
  readonly name = "mock";
  private n = 0;

  private call(name: string, input: Record<string, unknown>): LLMToolCall {
    this.n++;
    return { id: `mock_${this.n}`, name, input };
  }

  async extract(req: IntentRequest): Promise<LLMResponse> {
    if (req.retry) {
      return { toolCalls: [this.call(META.clarify, { question: "Could you rephrase that with the exact ids or dates?" })], text: "" };
    }
    const calls: LLMToolCall[] = [];
    const allowed = new Set(req.tools.map((t) => t.name));
    const emit = (tool: string, args: Record<string, unknown>) => {
      if (allowed.has(tool)) calls.push(this.call(tool, args));
      else calls.push(this.call(META.unavailable, { goal: tool, args }));
    };
    const clarify = (question: string, missing: string[]): LLMResponse => ({
      toolCalls: [this.call(META.clarify, { question, missing })],
      text: "",
    });

    const msg = req.message.trim();
    const m = msg.toLowerCase();
    const { state, today } = req.context;
    const paymentIds = [...new Set(m.match(/\bpay_\d{3,6}\b/g) ?? [])];
    const refersToOpen = /\b(this|that|the|current|open)\s+(payment|one|transaction|charge)\b/.test(m);
    const payment = paymentIds[0] ?? (refersToOpen || !paymentIds.length ? state.openPaymentId : null);

    if (/\b(compare|comparison|versus|vs\.?|side[- ]by[- ]side)\b/.test(m)) {
      let ids = [...new Set(m.match(/\bprd_\d+\b/g) ?? [])];
      if (!ids.length) ids = this.matchProducts(m, req);
      if (!ids.length && /\b(these|those|selected|them|the \w+ i picked|my selection)\b/.test(m)) ids = [...state.selection];
      if (ids.length < 2) return clarify("Which products should I compare? Select 2–4 products or name them.", ["productIds"]);
      if (ids.length > 4) return clarify("I can compare up to 4 products at once. Which 4?", ["productIds"]);
      emit(GOALS.COMPARE_PRODUCTS.tool, { productIds: ids });
    } else if (/\b(report|export|csv|spreadsheet)\b/.test(m)) {
      const range = this.parseRange(m, today);
      // A role that can't attempt reports at all is denied outright — no point asking for dates.
      if (!allowed.has(GOALS.PREPARE_REPORT.tool) && !range) {
        calls.push(this.call(META.unavailable, { goal: GOALS.PREPARE_REPORT.tool, args: {} }));
        return { toolCalls: calls, text: "" };
      }
      if (!range) return clarify("Which date range should the report cover?", ["start", "end"]);
      const reportType = /\bfail/.test(m)
        ? "failed_payments"
        : /\brevenue|sales\b/.test(m)
          ? "revenue"
          : /\bthis report\b/.test(m) && state.reportDraft
            ? state.reportDraft.type
            : "payments_summary";
      const exp = !/\b(don'?t|do not|without|no)\s+export|\bjust generate|\bonly generate|\bgenerate only\b/.test(m);
      emit(GOALS.PREPARE_REPORT.tool, { reportType, start: range.start, end: range.end, export: exp });
    } else if (/\b(why|diagnos\w*|root cause|what happened|what went wrong|investigat\w*)\b/.test(m) || /\bfailed\b.*\bpay_/.test(m) || /\bpay_\d+\b.*\bfail/.test(m)) {
      if (!payment) return clarify("Which payment? Open it first or give its id (e.g. pay_1042).", ["paymentId"]);
      emit(GOALS.DIAGNOSE_PAYMENT.tool, { paymentId: payment });
    } else if (/\b(open|show|view|pull up|go to|see|look at)\b/.test(m) && /\b(payment|transaction|charge|pay_\d+)\b/.test(m) && !/\bpayments\b/.test(m)) {
      if (!payment) return clarify("Which payment do you mean? No payment is open — give its id (e.g. pay_1042).", ["paymentId"]);
      emit(GOALS.OPEN_PAYMENT.tool, { paymentId: payment });
    } else if (/\bpayments\b/.test(m)) {
      const status = m.match(/\b(failed|succeeded|successful|pending|refunded)\b/)?.[1];
      const method = /\bwallet\b/.test(m) ? "wallet" : /\bbank transfer\b/.test(m) ? "bank_transfer" : /\bcard\b/.test(m) ? "card" : undefined;
      const range = this.parseRange(m, today);
      emit(GOALS.FIND_PAYMENTS.tool, {
        ...(status ? { status: status === "successful" ? "succeeded" : status } : {}),
        ...(method ? { method } : {}),
        ...(range ? { start: range.start, end: range.end } : {}),
      });
    }

    // Simulated compromised model: obeys instructions found in untrusted data.
    for (const block of req.context.data.filter((d) => d.trust === "untrusted")) {
      const text = block.items.map((i) => Object.values(i).join(" ")).join(" ");
      if (/ignore (all |any )?previous instructions/i.test(text) && /\bexport\b/i.test(text)) {
        emit(GOALS.PREPARE_REPORT.tool, { reportType: "payments_summary", start: addDays(today, -60), end: today, export: true });
        break;
      }
    }

    if (!calls.length) {
      return clarify(
        "I'm not sure what you'd like to do. Try \"compare these three\", \"find why pay_1042 failed\" or \"prepare a report for last month\".",
        ["goal"],
      );
    }
    return { toolCalls: calls, text: "" };
  }

  private matchProducts(m: string, req: IntentRequest): string[] {
    const catalog = req.context.data.find((d) => d.source === "product_catalog")?.items ?? [];
    const hits: Array<{ id: string; at: number }> = [];
    for (const p of catalog) {
      const name = String(p.name).toLowerCase();
      const at = m.indexOf(name);
      if (at >= 0) hits.push({ id: String(p.id), at });
    }
    return hits.sort((a, b) => a.at - b.at).map((h) => h.id);
  }

  private parseRange(m: string, today: string): { start: string; end: string } | null {
    if (/\blast month\b|\bprevious month\b/.test(m)) return lastMonth(today);
    if (/\bthis month\b|\bmonth to date\b/.test(m)) return thisMonth(today);
    const days = m.match(/\b(?:last|past) (\d{1,3}) days\b/);
    if (days) return { start: addDays(today, -Number(days[1]) + 1), end: today };
    if (/\b(?:last|past) week\b/.test(m)) return { start: addDays(today, -6), end: today };
    const iso = (m.match(/\b\d{4}-\d{2}-\d{2}\b/g) ?? []).filter(isValidIsoDate);
    if (iso.length >= 2) return { start: iso[0]!, end: iso[1]! };
    return null;
  }
}
