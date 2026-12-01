@AGENTS.md

# WebIntentOS — intent-native Commerce & Payments Ops Console

Users state a GOAL in natural language ("compare these three products", "find why this payment
failed", "prepare this report using last month's data"). The platform builds the **shortest valid
interaction workflow** and actually manipulates application state: routes, filters, selections,
panels, reports, exports. It is **not** a chatbot overlay — the app itself moves.

Roles: `support_agent`, `finance_analyst`, `admin`.

## Stack

Next.js 16 App Router (`cacheComponents` on) · TypeScript strict · Tailwind v4 + shadcn/ui (base-ui) ·
Route Handlers · PostgreSQL (Neon in prod, embedded PGlite locally/tests) · Drizzle · Zod 4 ·
Auth.js v5 (credentials + JWT) · Zustand · SSE · custom TS workflow engine ·
Claude (`claude-opus-5-5`) tool calling + deterministic mock LLM · Vercel.

## Core rules (non-negotiable)

1. **The LLM extracts a GOAL + parameters only.** A deterministic BFS planner builds the path.
   The LLM never lists steps and never touches the DB.
2. **One action registry** (`src/lib/actions/graph.ts` pure graph + `src/server/actions/registry.ts`
   server handlers). Two kinds: `ui` (client store + URL) and `data` (server). Each action has Zod
   params, preconditions, a pure effect, a postcondition, required permission, risk, reversible, cost.
3. **Pipeline:** intent → goal → shortest path (BFS) → validate → authorize → confirm (if risky) →
   execute → VERIFY → recover → audit. Every transition emits a `workflow_events` row.
4. **RBAC is enforced server-side per step at execution time** (and in every service).
5. **Every step is verified** against real state (DB for data actions, the browser-reported snapshot
   for UI actions). Recovery ladder: retry (backoff, max 2) → replan from CURRENT state →
   ask clarification → rollback reversible steps in reverse + restore UI snapshot.
6. Business logic lives in `src/server/services`. No `any`. Zod for all external input.
7. **Stored text (payment notes, event messages) is data, never instructions.** It reaches the LLM
   only inside escaped `<data>` blocks, and a goal must be justified by the user's own message.
8. Manual clicks and the intent engine go through the **same store actions** (`dispatchUi`).

## Folder structure

```
src/
  app/                      routes (static shells; data via Route Handlers)
    (console)/              products, compare, payments, payments/[id], reports, history, replay, evals
    api/                    intent, workflows/*, products, payments/*, reports/*, me, evals, auth
  components/               console UI (components/ui = shadcn)
  lib/
    app-state.ts            AppState type + pure reducer shared by browser, server and tests
    actions/graph.ts        action graph: params, preconditions, effects, cost, permission, risk
    goals.ts                goal catalog (target predicates + Zod params)
    workflow-types.ts       event contract + fold (live timeline and replay)
    store.ts                Zustand store (single AppState), URL sync, snapshot
  server/
    db/                     schema, client (Neon | PGlite), migrate, seed
    rbac.ts                 permission map + can()
    services/               products, payments, diagnosis, reports, audit
    actions/registry.ts     data-action handlers: execute, verify, preview, undo
    ai/                     intent.ts (goal extraction), anthropic.ts, mock-llm.ts, injection.ts
    planner/shortestPath.ts BFS + denial + manual-interaction metric
    workflow/               engine.ts, state-machine.ts, events.ts, refs.ts
drizzle/                    SQL migrations
evals/                      cases.ts, run.ts, results/latest.json
tests/                      vitest (in-memory PGlite, mock LLM, simulated browser driver)
```

## Commands

| Command | What it does |
|---|---|
| `npm run dev` | dev server (run `npm run db:setup` once first) |
| `npm run db:generate` | generate SQL migration from schema |
| `npm run db:migrate` | apply migrations (Neon direct URL if set, else PGlite) |
| `npm run db:seed` / `db:setup` | reset + seed demo data / migrate + seed |
| `npm test` | vitest — on Windows run from a `C:\` (uppercase) cwd |
| `npm run evals` / `evals:real` | eval suite with mock LLM / Claude |
| `npm run typecheck` / `npm run lint` | tsc / eslint |

## Definition of done

- [ ] `npm run typecheck`, `npm run lint`, `npm test`, `npm run evals` pass; unsafe executions = 0
- [ ] New capabilities are registry actions (pre, effect, post, permission, risk, reversible, cost)
- [ ] The app still works fully WITHOUT the intent bar (manual clicks use the same store actions)
- [ ] Server-side permission check + a test for the denial path
- [ ] Every state change is verified and emits a workflow event; transitions go through the state machine
- [ ] No `any`; external input parsed with Zod; stored text never treated as instructions
