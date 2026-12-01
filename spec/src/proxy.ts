import NextAuth from "next-auth";
import { authConfig } from "./auth.config";

/**
 * Next 16 "proxy" (formerly middleware): redirects unauthenticated page requests to /login.
 * API routes authenticate themselves (they return 401 JSON instead of redirecting).
 */
const { auth } = NextAuth(authConfig);
export default auth;

export const config = {
  matcher: ["/((?!api|_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|ico)$).*)"],
};
