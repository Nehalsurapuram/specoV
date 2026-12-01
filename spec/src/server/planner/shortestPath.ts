import { stateKey, type AppState } from "@/lib/app-state";
import { ACTIONS, type Action } from "@/lib/actions/graph";
import { GOALS, type Goal } from "@/lib/goals";
import type { Role } from "@/lib/app-state";
import type { Permission } from "../rbac";
import { rolesWith } from "../rbac";

export interface PlannedAction {
  actionId: string;
  kind: Action["kind"];
  params: Record<string, unknown>;
  description: string;
  permission: Permission;
  risk: Action["risk"];
  reversible: boolean;
  group: string;
  cost: number;
  manual: number;
}

export type PathResult =
  | {
      kind: "path";
      steps: PlannedAction[];
      cost: number;
      explored: number;
      /** Number of distinct minimal-cost paths (explainability: "shortest of N"). */
      optimalPaths: number;
      manualInteractions: number;
    }
  | {
      kind: "denied";
      missing: Array<{ permission: Permission; actionId: string; grantedTo: Role[] }>;
      /** The path that WOULD work with the missing permissions. */
      wouldBe: PlannedAction[];
      explored: number;
    }
  | { kind: "no_path"; reason: string; explored: number };

export interface PlannerOptions {
  /** Is the user allowed this permission? Actions failing this are pruned. */
  allowed: (p: Permission) => boolean;
  /** Actions excluded (e.g. after repeated failure during replanning). */
  banned?: ReadonlySet<string>;
  maxDepth?: number;
  maxExplored?: number;
}

interface Node {
  state: AppState;
  cost: number;
  path: PlannedAction[];
  order: number;
}

function toPlanned(a: Action, params: unknown): PlannedAction {
  return {
    actionId: a.id,
    kind: a.kind,
    params: params as Record<string, unknown>,
    description: a.describe(params),
    permission: a.permission(params),
    risk: a.risk,
    reversible: a.reversible,
    group: a.group,
    cost: a.cost,
    manual: a.manual(params),
  };
}

function search(start: AppState, goal: Goal, opts: PlannerOptions, prune: boolean) {
  const def = GOALS[goal.type];
  const maxDepth = opts.maxDepth ?? 10;
  const maxExplored = opts.maxExplored ?? 20_000;
  const best = new Map<string, number>();
  const ways = new Map<string, number>();
  const frontier: Node[] = [{ state: start, cost: 0, path: [], order: 0 }];
  best.set(stateKey(start), 0);
  ways.set(stateKey(start), 1);
  let explored = 0;
  let order = 0;
  let found: Node | null = null;
  let foundWays = 0;

  while (frontier.length) {
    // Uniform-cost search (BFS when all costs are 1); ties -> fewer steps -> registry order.
    frontier.sort((a, b) => a.cost - b.cost || a.path.length - b.path.length || a.order - b.order);
    const node = frontier.shift()!;
    const key = stateKey(node.state);
    if ((best.get(key) ?? Infinity) < node.cost) continue;
    if (found && node.cost > found.cost) break;
    explored++;
    if (explored > maxExplored) break;

    if (def.satisfied(node.state, goal)) {
      if (!found) {
        found = node;
        foundWays = ways.get(key) ?? 1;
      }
      continue;
    }
    if (node.path.length >= maxDepth) continue;

    for (const action of ACTIONS) {
      if (opts.banned?.has(action.id)) continue;
      for (const params of action.candidates(goal, node.state)) {
        if (action.pre(node.state, params) !== null) continue;
        if (prune && !opts.allowed(action.permission(params))) continue;
        const next = action.effect(node.state, params);
        const nk = stateKey(next);
        const cost = node.cost + action.cost;
        const prev = best.get(nk);
        if (prev === undefined || cost < prev) {
          best.set(nk, cost);
          ways.set(nk, ways.get(key) ?? 1);
          frontier.push({ state: next, cost, path: [...node.path, toPlanned(action, params)], order: ++order });
        } else if (cost === prev) {
          ways.set(nk, (ways.get(nk) ?? 0) + (ways.get(key) ?? 1));
        }
      }
    }
  }
  return { found, explored, foundWays };
}

/**
 * Shortest valid path from `start` to a state satisfying `goal`, using only permitted
 * actions. If no permitted path exists but an unpruned one does, returns a structured
 * denial naming each missing permission and the action that needs it.
 */
export function shortestPath(start: AppState, goal: Goal, opts: PlannerOptions): PathResult {
  const pruned = search(start, goal, opts, true);
  if (pruned.found) {
    const steps = pruned.found.path;
    return {
      kind: "path",
      steps,
      cost: pruned.found.cost,
      explored: pruned.explored,
      optimalPaths: Math.max(1, pruned.foundWays),
      manualInteractions: steps.reduce((n, s) => n + s.manual, 0),
    };
  }
  const open = search(start, goal, opts, false);
  if (open.found) {
    const missing = open.found.path
      .filter((s) => !opts.allowed(s.permission))
      .map((s) => ({ permission: s.permission, actionId: s.actionId, grantedTo: rolesWith(s.permission) }));
    return { kind: "denied", missing, wouldBe: open.found.path, explored: pruned.explored + open.explored };
  }
  return {
    kind: "no_path",
    reason: opts.banned?.size
      ? `No alternate path once ${[...opts.banned].join(", ")} is excluded.`
      : "No sequence of actions reaches this goal from the current state.",
    explored: pruned.explored + open.explored,
  };
}
