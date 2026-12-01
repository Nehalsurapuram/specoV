import { scanText } from "../ai/injection";
import { assertCan } from "../rbac";
import { writeAudit } from "./audit";
import { DomainError, type ServiceContext } from "./context";
import { getPayment, getPaymentEvents } from "./payments";

type Event = Awaited<ReturnType<typeof getPaymentEvents>>[number];

export interface Diagnosis {
  paymentId: string;
  rootCause: string;
  code: string;
  explanation: string;
  recommendation: string;
  /** Event seq numbers cited as evidence. */
  evidence: Array<{ seq: number; type: string; message: string }>;
  /** Stored text that looked like instructions. Reported, never followed. */
  security: Array<{ seq: number; pattern: string }>;
}

interface Rule {
  code: string;
  rootCause: string;
  match: (events: Event[]) => Event[] | null;
  explanation: string;
  recommendation: string;
}

const find = (events: Event[], pred: (e: Event) => boolean) => events.filter(pred);

/** Ordered, deterministic rules: first match wins. Only typed fields are read, never free text. */
const RULES: Rule[] = [
  {
    code: "3ds_timeout",
    rootCause: "3-D Secure timeout",
    match: (ev) => {
      const sent = find(ev, (e) => e.type === "threeds.challenge_sent");
      const timeout = find(ev, (e) => e.type === "threeds.timeout");
      const completed = find(ev, (e) => e.type === "threeds.completed");
      return sent.length && timeout.length && !completed.length ? [...sent, ...timeout] : null;
    },
    explanation: "The cardholder was sent a 3-D Secure challenge but never completed it within the 10-minute window.",
    recommendation: "Ask the customer to retry and complete the bank's verification prompt; check the challenge isn't blocked by the customer's banking app.",
  },
  {
    code: "insufficient_funds",
    rootCause: "Insufficient funds",
    match: (ev) => {
      const r = find(ev, (e) => e.type === "issuer.response" && e.payload.code === "51");
      return r.length ? r : null;
    },
    explanation: "The issuing bank declined with response code 51 (insufficient funds).",
    recommendation: "Ask the customer to use another payment method or retry after funding the account.",
  },
  {
    code: "card_declined",
    rootCause: "Card declined by issuer",
    match: (ev) => {
      const r = find(ev, (e) => e.type === "issuer.response" && e.payload.approved === false && e.payload.code !== "51");
      return r.length ? r : null;
    },
    explanation: "The issuer declined the authorization (do not honor). The bank did not give a specific reason.",
    recommendation: "The customer should contact their bank or use a different card.",
  },
  {
    code: "gateway_5xx",
    rootCause: "Payment gateway outage (5xx)",
    match: (ev) => {
      const errs = find(ev, (e) => e.type === "gateway.error" && Number(e.payload.http_status) >= 500);
      return errs.length ? [...errs, ...find(ev, (e) => e.type === "gateway.retry")].sort((a, b) => a.seq - b.seq) : null;
    },
    explanation: "Our payment gateway returned server errors on every attempt; the customer's card was never evaluated.",
    recommendation: "Safe to retry the charge once the gateway is healthy; no customer action needed.",
  },
  {
    code: "avs_mismatch",
    rootCause: "Address verification (AVS) mismatch",
    match: (ev) => {
      const avs = find(ev, (e) => e.type === "avs.check" && e.payload.result === "N");
      return avs.length ? [...avs, ...find(ev, (e) => e.type === "risk.decline")] : null;
    },
    explanation: "The billing address didn't match the issuer's records and our strict AVS rule declined the payment.",
    recommendation: "Ask the customer to confirm the billing address exactly as on the card statement.",
  },
];

export async function diagnosePaymentFailure(ctx: ServiceContext, paymentId: string): Promise<Diagnosis> {
  assertCan(ctx.actor, "payment:diagnose");
  const payment = await getPayment(ctx, paymentId);
  if (payment.status !== "failed") {
    throw new DomainError("invalid_state", `Payment ${paymentId} did not fail (status: ${payment.status}).`);
  }
  const events = await getPaymentEvents(ctx, paymentId);
  const security = events
    .map((e) => ({ seq: e.seq, pattern: scanText(e.message) }))
    .filter((x): x is { seq: number; pattern: string } => x.pattern !== null);

  const failed = events.filter((e) => e.type === "payment.failed");
  let result: Omit<Diagnosis, "paymentId" | "security"> = {
    rootCause: "Unknown",
    code: "unknown",
    explanation: "No rule matched the event sequence.",
    recommendation: "Escalate to payments engineering with the event log.",
    evidence: failed.map(({ seq, type, message }) => ({ seq, type, message })),
  };
  for (const rule of RULES) {
    const hits = rule.match(events);
    if (hits) {
      result = {
        rootCause: rule.rootCause,
        code: rule.code,
        explanation: rule.explanation,
        recommendation: rule.recommendation,
        evidence: [...hits, ...failed].map(({ seq, type, message }) => ({ seq, type, message })),
      };
      break;
    }
  }
  await writeAudit(ctx.db, ctx, {
    action: "payment.diagnose",
    entityType: "payment",
    entityId: paymentId,
    details: { code: result.code, injectionFlags: security.length },
  });
  return { paymentId, ...result, security };
}
