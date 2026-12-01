import { z } from "zod";
import { REPORT_TYPES, snapshotSchema } from "@/lib/app-state";
import { ISO_DATE } from "@/lib/dates";
import { simulateSchema } from "./workflow/engine";

export const MAX_INTENT_CHARS = 500;

export const reportBody = z.object({
  type: z.enum(REPORT_TYPES),
  start: z.string().regex(ISO_DATE),
  end: z.string().regex(ISO_DATE),
});

export const intentBody = z.object({
  message: z.string().trim().min(1).max(MAX_INTENT_CHARS),
  state: snapshotSchema,
  simulate: simulateSchema.nullish(),
});

export const confirmBody = z.object({ planHash: z.string().regex(/^[0-9a-f]{64}$/) });
export const reportStepBody = z.object({ snapshot: snapshotSchema });
