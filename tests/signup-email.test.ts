// Sign-up (lib/auth.ts) makes accounts only for one plain email address, and the code email route (app/api/verify/send)
// never sends to anything else. Auth.js, the database and the mailer are replaced by stand-ins.
import { beforeEach, describe, expect, it, vi } from "vitest";

type Provider = { id?: string; authorize?: (credentials: unknown, request: unknown) => Promise<unknown> };

const h = vi.hoisted(() => ({
  config: null as null | { providers: Provider[] },
  findUnique: vi.fn(),
  create: vi.fn(),
  verificationFind: vi.fn(),
  upsert: vi.fn(),
  deleteMany: vi.fn(),
  send: vi.fn(),
}));

vi.mock("next-auth", () => ({
  default: (config: { providers: Provider[] }) => {
    h.config = config;
    return { handlers: {}, auth: async () => null, signIn: async () => {}, signOut: async () => {} };
  },
  CredentialsSignin: class CredentialsSignin extends Error {
    code = "credentials";
  },
}));
vi.mock("next-auth/providers/google", () => ({ default: (options: object) => ({ id: "google", ...options }) }));
vi.mock("next-auth/providers/credentials", () => ({ default: (options: object) => ({ id: "credentials", ...options }) }));
vi.mock("@auth/prisma-adapter", () => ({ PrismaAdapter: () => ({}) }));
vi.mock("bcryptjs", () => ({ default: { hash: async () => "hashed", compare: async () => true } }));
vi.mock("@/lib/rate-limit", () => ({
  clientIpOf: () => "203.0.113.7",
  loginAllowed: async () => ({ ok: true }),
  signupAllowed: async () => ({ ok: true }),
}));
vi.mock("@/lib/activity", () => ({ logLogin: async () => {} }));
vi.mock("@/lib/db", () => ({
  db: {
    user: { findUnique: h.findUnique, create: h.create },
    emailVerification: { findUnique: h.verificationFind, upsert: h.upsert, deleteMany: h.deleteMany },
  },
}));
vi.mock("@/lib/email-verify", () => ({ verificationEnabled: () => true, sendVerificationEmail: h.send }));
vi.mock("@/lib/debug-agent", () => ({ reportError: async () => {} }));
vi.mock("@/auth", () => ({ auth: async () => ({ user: { pendingId: "user-1" } }) }));

import "@/lib/auth";
import { POST as sendCode } from "@/app/api/verify/send/route";

const signIn = (email: unknown, password = "a-long-password") => {
  const credentials = h.config?.providers.find((p) => p.id === "credentials");
  if (!credentials?.authorize) throw new Error("the Credentials provider was not set up");
  return credentials.authorize({ email, password }, { headers: new Headers() });
};

beforeEach(() => {
  for (const f of [h.findUnique, h.create, h.verificationFind, h.upsert, h.deleteMany, h.send]) f.mockReset();
});

describe("sign-up makes an account only for one plain email address", () => {
  it.each([
    "me@example.com, you@example.com",
    "me@example.com;you@example.com",
    "Me <me@example.com>",
    '"me you"@example.com',
    "team: me@example.com, you@example.com;",
  ])("refuses %j and creates no account", async (email) => {
    h.findUnique.mockResolvedValue(null);
    await expect(signIn(email)).rejects.toMatchObject({ code: "invalid_email" });
    expect(h.create).not.toHaveBeenCalled();
  });

  it("creates the account for a normal address, in lower case", async () => {
    h.findUnique.mockResolvedValue(null);
    h.create.mockImplementation(async ({ data }: { data: { email: string; name: string } }) => ({
      id: "new-1",
      name: data.name,
      email: data.email,
    }));
    await expect(signIn("  New.Person@Example.com ")).resolves.toEqual({
      id: "new-1",
      name: "new.person",
      email: "new.person@example.com",
    });
    expect(h.create).toHaveBeenCalledTimes(1);
  });

  it("does not even look up an email longer than any real address", async () => {
    await expect(signIn(`${"a".repeat(250)}@example.com`)).resolves.toBeNull();
    expect(h.findUnique).not.toHaveBeenCalled();
  });

  it("still lets an existing account sign in: the check is only for new accounts", async () => {
    h.findUnique.mockResolvedValue({ id: "old-1", name: "Old", email: "old@example.com", password: "hashed" });
    await expect(signIn("old@example.com")).resolves.toEqual({ id: "old-1", name: "Old", email: "old@example.com" });
  });
});

describe("the code email route sends only to one plain address", () => {
  it("answers 400 and sends nothing for an account whose email is a list", async () => {
    h.findUnique.mockResolvedValue({ email: "me@example.com,you@example.com", emailVerified: null });
    const res = await sendCode();
    expect(res.status).toBe(400);
    expect(h.send).not.toHaveBeenCalled();
    expect(h.upsert).not.toHaveBeenCalled();
  });

  it("sends the code to a plain address", async () => {
    h.findUnique.mockResolvedValue({ email: "me@example.com", emailVerified: null });
    h.verificationFind.mockResolvedValue(null);
    h.upsert.mockResolvedValue({});
    const res = await sendCode();
    expect(res.status).toBe(200);
    expect(h.send).toHaveBeenCalledWith("me@example.com", expect.stringMatching(/^\d{6}$/));
  });
});
