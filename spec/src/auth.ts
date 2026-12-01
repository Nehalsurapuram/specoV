import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import NextAuth from "next-auth";
import Credentials from "next-auth/providers/credentials";
import { z } from "zod";
import { authConfig } from "./auth.config";
import { getDb } from "./server/db/client";
import { users } from "./server/db/schema";

const credentials = z.object({ email: z.email().max(200), password: z.string().min(1).max(200) });

export const { handlers, auth, signIn, signOut } = NextAuth({
  ...authConfig,
  providers: [
    Credentials({
      credentials: { email: {}, password: {} },
      async authorize(raw) {
        const parsed = credentials.safeParse(raw);
        if (!parsed.success) return null;
        const db = await getDb();
        const [u] = await db.select().from(users).where(eq(users.email, parsed.data.email.toLowerCase()));
        if (!u || !(await bcrypt.compare(parsed.data.password, u.passwordHash))) return null;
        return { id: u.id, name: u.name, email: u.email, role: u.role };
      },
    }),
  ],
});
