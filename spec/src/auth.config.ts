import type { NextAuthConfig } from "next-auth";
import { ROLES, type Role } from "@/lib/app-state";

/**
 * Edge/proxy-safe Auth.js config (no DB imports). The Credentials provider is added in
 * auth.ts. Sessions are JWTs carrying the user id and role.
 */
export const authConfig = {
  pages: { signIn: "/login" },
  session: { strategy: "jwt", maxAge: 60 * 60 * 8 },
  trustHost: true,
  providers: [],
  callbacks: {
    authorized({ auth, request }) {
      const isLogin = request.nextUrl.pathname.startsWith("/login");
      if (isLogin) return true;
      return Boolean(auth?.user);
    },
    jwt({ token, user }) {
      if (user) {
        token.uid = user.id;
        token.role = (user as { role?: Role }).role;
      }
      return token;
    },
    session({ session, token }) {
      if (typeof token.uid === "string") session.user.id = token.uid;
      const role = token.role;
      if (typeof role === "string" && (ROLES as readonly string[]).includes(role)) session.user.role = role as Role;
      return session;
    },
  },
} satisfies NextAuthConfig;
