import NextAuth, { CredentialsSignin } from "next-auth";
import Google from "next-auth/providers/google";
import Credentials from "next-auth/providers/credentials";
import { PrismaAdapter } from "@auth/prisma-adapter";
import type { Adapter } from "next-auth/adapters";
import { db } from "@/lib/db";
import bcrypt from "bcryptjs";
import { clientIpOf, loginAllowed, signupAllowed } from "@/lib/rate-limit";
import { verificationEnabled } from "@/lib/email-verify";
import { logLogin } from "@/lib/activity";
import { MAX_EMAIL_LENGTH, isPlainEmail } from "@/lib/email-address";

const MIN_PASSWORD_LENGTH = 8;

// Email address inside a Google id_token (the signed "who is this" ticket Google sends back).
function emailFromIdToken(idToken?: string | null): string | null {
  try {
    if (!idToken) return null;
    const payload = JSON.parse(Buffer.from(idToken.split(".")[1], "base64url").toString("utf8"));
    return typeof payload.email === "string" ? payload.email.toLowerCase() : null;
  } catch {
    return null;
  }
}

/**
 * THE BUG THAT KEPT SHOWING THE WRONG ACCOUNT: when somebody is already logged in and then signs in
 * with a different Google account, Auth.js silently ATTACHES that second Google account to the
 * logged-in user (and keeps them logged in as the old person). From then on the new Gmail always
 * opens the old account. This guard refuses to attach a Google account whose email belongs to
 * somebody else.
 */
const baseAdapter = PrismaAdapter(db) as Adapter;
const adapter: Adapter = {
  ...baseAdapter,
  async linkAccount(account) {
    const googleEmail = emailFromIdToken(account.id_token);
    if (googleEmail) {
      const owner = await db.user.findUnique({ where: { id: account.userId }, select: { email: true } });
      if (owner && owner.email.toLowerCase() !== googleEmail) {
        throw new Error("ACCOUNT_MISMATCH: this Google account belongs to a different user");
      }
    }
    await baseAdapter.linkAccount!(account);
    return account;
  },
};

// Shown to the user on the landing page (see app/page.tsx -> AUTH_ERRORS).
class PasswordTooShortError extends CredentialsSignin {
  code = "password_too_short";
}
// Too many tries for this email or from this address (lib/rate-limit.ts): stops password guessing and mass sign-ups.
class TooManyAttemptsError extends CredentialsSignin {
  code = "too_many_attempts";
}
// A new account needs one plain address (lib/email-address.ts): the code email goes to it, and a list would reach everyone on it.
class InvalidEmailError extends CredentialsSignin {
  code = "invalid_email";
}

export const { handlers, auth, signIn, signOut } = NextAuth({
  adapter,
  session: { strategy: "jwt" },
  trustHost: true,
  providers: [
    Google({
      clientId: process.env.AUTH_GOOGLE_ID,
      clientSecret: process.env.AUTH_GOOGLE_SECRET,
      // Always show Google's account chooser. Without this Chrome silently signs in with the
      // last Google account, so a person with a NEW Gmail kept landing in the OLD account.
      authorization: { params: { prompt: "select_account" } },
    }),
    Credentials({
      name: "Credentials",
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Password", type: "password" },
      },
      async authorize(credentials, request) {
        const email =
          typeof credentials?.email === "string"
            ? credentials.email.trim().toLowerCase()
            : "";
        const password =
          typeof credentials?.password === "string" ? credentials.password : "";

        // Returning null => the client receives the generic "CredentialsSignin" error.
        // (Throwing a plain Error here shows up in the browser as "Configuration".)
        if (!email || !password) return null;
        if (email.length > MAX_EMAIL_LENGTH) return null; // longer than any real address: not worth a lookup

        const ip = clientIpOf(request.headers);
        if (!(await loginAllowed(email, ip)).ok) throw new TooManyAttemptsError();

        const user = await db.user.findUnique({ where: { email } });

        // Unknown email => create the account (sign-up).
        if (!user) {
          // Only for NEW accounts, so nobody who already has one is locked out.
          if (!isPlainEmail(email)) throw new InvalidEmailError();
          if (password.length < MIN_PASSWORD_LENGTH) {
            throw new PasswordTooShortError();
          }
          // each new account gets free tokens: a few sign-ups per address and hour
          if (!(await signupAllowed(ip)).ok) throw new TooManyAttemptsError();
          const hashedPassword = await bcrypt.hash(password, 10);
          const created = await db.user.create({
            data: {
              email,
              name: email.split("@")[0],
              password: hashedPassword,
              termsAccepted: false,
            },
          });
          return { id: created.id, name: created.name, email: created.email };
        }

        // Account exists but has no password => it was created with Google.
        // It must NOT be possible to log into it with an arbitrary password.
        if (!user.password) {
          await logLogin({ userId: user.id, email, type: "LOGIN_FAILED", method: "credentials" });
          return null;
        }

        const isValid = await bcrypt.compare(password, user.password);
        if (!isValid) {
          await logLogin({ userId: user.id, email, type: "LOGIN_FAILED", method: "credentials" });
          return null;
        }

        return { id: user.id, name: user.name, email: user.email };
      },
    }),
  ],
  // Admin dashboard: every login and logout is recorded with IP, location and device (lib/activity.ts).
  events: {
    async signIn({ user, account }) {
      await logLogin({ userId: user.id, email: user.email, type: "LOGIN", method: account?.provider });
    },
    async signOut(message) {
      const token = (message as { token?: { sub?: string; email?: string | null } | null }).token;
      await logLogin({ userId: token?.sub, email: token?.email, type: "LOGOUT" });
    },
  },
  callbacks: {
    // An admin can block a person (users.blockedAt). A blocked person cannot sign in at all.
    async signIn({ user, account }) {
      const email = user?.email?.toLowerCase();
      if (!email) return true;
      try {
        const u = await db.user.findUnique({ where: { email }, select: { blockedAt: true } });
        if (u?.blockedAt) {
          await logLogin({ email, type: "LOGIN_FAILED", method: `${account?.provider ?? "unknown"}:blocked` });
          return false;
        }
      } catch {
        // database unreachable: do not lock everybody out
      }
      return true;
    },
    // Runs on every sign-in and every session read.
    // 1) On sign-in `user` is the account that JUST logged in: the cookie is bound to it, so an old
    //    login (for example another Gmail) can never survive a new sign-in.
    // 2) Name / email / photo are re-read from the database each time, so a profile change shows up
    //    everywhere (server pages and APIs) without logging out and in again.
    async jwt({ token, user }) {
      if (user?.id) token.sub = user.id;
      if (token.sub) {
        try {
          const u = await db.user.findUnique({
            where: { id: token.sub },
            select: { name: true, email: true, image: true, emailVerified: true, blockedAt: true },
          });
          if (u) {
            token.name = u.name;
            token.email = u.email;
            token.picture = u.image;
            // Blocked by an admin: takes effect on the very next request, even with a valid cookie.
            token.blocked = !!u.blockedAt;
            // Email verification: when it is switched on, the account is only usable after the
            // 6-digit code from the email was entered (users.emailVerified is set).
            let verified = !!u.emailVerified || !verificationEnabled();
            if (!verified && process.env.EMAIL_VERIFY_GOOGLE === "false") {
              // Optional: Google has already confirmed this address, so no code is needed.
              const g = await db.account.findFirst({ where: { userId: token.sub, provider: "google" }, select: { provider: true } });
              if (g) {
                verified = true;
                await db.user.update({ where: { id: token.sub }, data: { emailVerified: new Date() } });
              }
            }
            token.emailVerified = verified;
          }
        } catch {
          // database unreachable: keep what the cookie already has
        }
      }
      return token;
    },
    // With the JWT strategy Auth.js only exposes name/email/image on the session.
    // Without this callback `session.user.id` is always undefined, which made
    // /api/orchestrate and /api/history answer 401 for logged-in users.
    async session({ session, token }) {
      if (session.user && token?.sub) {
        // Blocked by an admin: the session carries no id, so every API answers "sign in" (401).
        if (token.blocked === true) {
          session.user = { blocked: true } as unknown as typeof session.user;
          return session;
        }
        // Not verified yet: the session carries NO id, email or name. Every API that needs
        // `session.user.id` (or an admin email) therefore answers "sign in", and the editor
        // page sends the person to /verify. Only the verify endpoints use `pendingId`.
        if (token.emailVerified !== true) {
          session.user = { pendingVerification: true, pendingId: token.sub } as unknown as typeof session.user;
          return session;
        }
        session.user.id = token.sub;
        session.user.name = (token.name as string | null | undefined) ?? session.user.name;
        session.user.email = (token.email as string | undefined) ?? session.user.email;
        session.user.image = (token.picture as string | null | undefined) ?? null;
      }
      return session;
    },
  },
  pages: {
    signIn: "/",
    error: "/", // show sign-in errors on our own landing page
  },
});