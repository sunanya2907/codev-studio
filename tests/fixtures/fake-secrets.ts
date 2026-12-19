// FAKE secrets for tests. They look real to our own scanner (that is the point: the scanner must find them), but they are
// not real, and they must never exist as one literal string in the repository: GitHub push protection (and any other secret
// scanner) reads files, not intent, and blocks the push. So every value is joined from pieces at run time.
// tests/repo-hygiene.test.ts fails if a secret-shaped literal appears anywhere in the repository.
const j = (...parts: string[]) => parts.join("");

export const FAKE = {
  stripeLive: () => j("sk", "_", "live", "_", "4eC39HqLyjWDarjt", "T1zdp7dc"),
  stripeTest: () => j("sk", "_", "test", "_", "4eC39HqLyjWDarjt", "T1zdp7dc"),
  razorpayLive: () => j("rzp", "_", "live", "_", "aBcDeFgH", "iJkLmN"),
  razorpayTest: () => j("rzp", "_", "test", "_", "aBcDeFgH", "iJkLmN"),
  googleApiKey: () => j("AI", "za", "SyD4v-Xq2n8L0cT7", "yH3jK9mP1rS5tU6wV8x"),
  webhookSecret: () => j("wh", "sec", "_", "abcdefghijklm", "nopqrstuvwxyz123456"),
  githubToken: () => j("gh", "p", "_", "abcdefghijklm", "nopqrstuvwxyz0123456789ABCD"),
  awsAccessKey: () => j("AK", "IA", "IOSFODNN7", "EXAMPLE"),
  privateKeyHeader: () => j("-----", "BEGIN RSA ", "PRIVATE KEY", "-----"),
  aiApiKey: () => j("sk", "-", "proj", "-", "abcdefghijklm", "nopqrstuvwxyz0123456789ABCD"),
  jwt: () => [j("ey", "JhbGciOiJIUzI1NiJ9"), j("ey", "JzdWIiOiIxMjM0NTY3ODkwIn0"), "dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk"].join("."),
  databaseUrl: () => j("postgres", "ql", "://", "admin", ":", "Xk29fjs02kd", "@", "db.prod-host.example.com", ":5432/app"),
  sessionSecretValue: () => j("n3Fq8Zr1", "Lw0Pq7Vb", "5Tm2Kx9Y", "d4Hc6Ja"),
  hexApiKeyValue: () => j("9fa81c2b", "7d4e0a35", "f6c1b8d2", "e7a49051"),
};
