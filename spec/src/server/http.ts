import { eq } from "drizzle-orm";
import { connection } from "next/server";
import { ZodError, type z } from "zod";
import { auth } from "@/auth";
import { getDb, type Db } from "./db/client";
import { users } from "./db/schema";
import { logger } from "./logger";
import { PermissionError, type Actor } from "./rbac";
import { DomainError } from "./services/context";
import { WorkflowError } from "./workflow/engine";

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** The signed-in user with their CURRENT role from the DB (never trusted from the token). */
export async function requireActor(): Promise<{ actor: Actor; db: Db }> {
  const session = await auth();
  const id = session?.user?.id;
  if (!id) throw new HttpError(401, "Not signed in.");
  const db = await getDb();
  const [u] = await db.select().from(users).where(eq(users.id, id));
  if (!u) throw new HttpError(401, "Unknown user.");
  return { actor: { id: u.id, name: u.name, role: u.role }, db };
}

export async function parseBody<S extends z.ZodType>(req: Request, schema: S, maxBytes = 64_000): Promise<z.infer<S>> {
  const text = await req.text();
  if (text.length > maxBytes) throw new HttpError(413, "Request body too large.");
  let json: unknown;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    throw new HttpError(400, "Invalid JSON.");
  }
  return schema.parse(json);
}

export function errorResponse(err: unknown): Response {
  if (err instanceof HttpError) return Response.json({ error: err.message }, { status: err.status });
  if (err instanceof PermissionError) {
    return Response.json(
      { error: err.message, code: "permission_denied", permission: err.decision.permission, grantedTo: err.decision.grantedTo },
      { status: 403 },
    );
  }
  if (err instanceof WorkflowError) return Response.json({ error: err.message }, { status: err.status });
  if (err instanceof DomainError) {
    const status = err.code === "not_found" ? 404 : err.code === "conflict" || err.code === "invalid_state" ? 409 : err.code === "transient" ? 503 : 400;
    return Response.json({ error: err.message, code: err.code }, { status });
  }
  if (err instanceof ZodError) {
    return Response.json({ error: "Invalid input", issues: err.issues.map((i) => `${i.path.join(".")}: ${i.message}`) }, { status: 400 });
  }
  logger.error("unhandled", { error: err instanceof Error ? err.message : String(err) });
  return Response.json({ error: "Internal error" }, { status: 500 });
}

/** Wraps a route handler with auth + uniform error mapping. */
export function route<C>(handler: (req: Request, ctx: C, session: { actor: Actor; db: Db }) => Promise<Response>) {
  return async (req: Request, ctx: C): Promise<Response> => {
    // Request-time only: lets Next stop prerendering here instead of inside our try/catch.
    await connection();
    try {
      return await handler(req, ctx, await requireActor());
    } catch (err) {
      return errorResponse(err);
    }
  };
}
