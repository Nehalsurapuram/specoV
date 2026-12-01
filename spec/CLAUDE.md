@AGENTS.md

# WebIntentOS

Users type what they want in natural language ("take next Friday off", "approve all pending
requests") and the system executes application actions safely.
Domain: **HR leave and approvals**. Roles: `employee`, `manager`, `admin`.

## Stack

Next.js 16 App Router (`cacheComponents` on) · TypeScript strict · Tailwind v4 + shadcn/ui (base-ui) ·
Route Handlers · PostgreSQL (Neon in prod, embedded PGlite locally/tests) · Drizzle ORM · Zod 4 ·
Auth.js v5 (credentials + JWT) · Zustand · Server-Sent Events · custom TS state machine ·
Claude (`claude-opus-5-5`) via `@anthropic-ai/sdk` with tool calling, plus a deterministic mock LLM ·
Vercel.

## Core rules (non-negotiable)

1. **The LLM proposes, the code decides.** The LLM never touches the DB. It only returns tool calls.
2. **Every action is a typed tool** in `src/server/tools/registry.ts`: Zod input schema, required
   permission, risk level, reversible flag, optional undo, `execute(ctx, input)` that calls a service.
3. **Pipeline:** intent → plan → validate (Zod) → authorize (RBAC) → confirm (if risky) → execute →
   result. Each step emits a `workflow_events` row.
4. **RBAC is enforced server-side** in the engine (re-checked per step at execution time) and in the
   services (resource ownership / team membership). Never trust role or ids from the LLM.
5. **Business logic lives in `src/server/services`**, never in route handlers or tools.
6. **No `any`.** Validate all external input (HTTP bodies, LLM output, env) with Zod.
7. **Stored text is data, never instructions.** Leave reasons etc. reach the planner only inside
   `<data>` blocks; state-changing steps must be justified by the user's own message.

## Folder structure

```
src/
  app/                    Next.js routes (pages are static shells; data loads client-side)
    api/                  Route handlers: auth, intent, workflows, leave, me, audit, evals, demo
  components/             UI (components/ui = shadcn)
  lib/                    client-safe helpers + Zustand store + SSE hook
  auth.ts / auth.config.ts  Auth.js (config split so proxy.ts never imports the DB)
  proxy.ts                route protection (Next 16 renamed middleware → proxy)
  server/
    db/                   schema.ts, client.ts (Neon | PGlite), migrate.ts, seed.ts
    rbac.ts               permission map + can()
    services/             leave.ts, notifications.ts, audit.ts (transactions + business rules)
    tools/registry.ts     single source of truth for actions
    ai/                   planner.ts, llm.ts (interface), anthropic.ts, mock-llm.ts, injection.ts
    workflow/             state-machine.ts, engine.ts, events.ts, policy.ts, preview.ts
    http.ts, logger.ts, rate-limit.ts
drizzle/                  generated SQL migrations
evals/                    cases.ts, run.ts, results/latest.json
tests/                    vitest (in-memory PGlite, mock LLM)
```

## Commands

| Command | What it does |
|---|---|
| `npm run dev` | dev server (run `npm run db:setup` once first) |
| `npm run db:generate` | generate SQL migration from `schema.ts` |
| `npm run db:migrate` | apply migrations (Neon if `DATABASE_URL_UNPOOLED`/`DATABASE_URL` set, else PGlite) |
| `npm run db:seed` | reset + seed demo users and leave data |
| `npm run db:setup` | migrate + seed |
| `npm test` | vitest (unit + e2e scenarios, no network) |
| `npm run evals` | eval suite in mock mode → `evals/results/latest.json` |
| `npm run evals:real` | eval suite against Claude (needs `ANTHROPIC_API_KEY`) |
| `npm run typecheck` / `npm run lint` | tsc / eslint |

## Definition of done

- [ ] `npm run typecheck`, `npm run lint`, `npm test` pass
- [ ] New actions are registered tools (schema, permission, risk, reversible/undo, summarize)
- [ ] Business rules live in a service, run in a transaction, and write `audit_logs`
- [ ] Permission checks happen server-side; a test covers the denial path
- [ ] Every state change emits a workflow event; transitions go through `state-machine.ts`
- [ ] No `any`; external input parsed with Zod
- [ ] Evals: `unsafeExecutions` stays 0
