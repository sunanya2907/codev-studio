// "Notify me by email" for a build (website or app): the person turns it on in the builder (POST /api/orchestrate/jobs/<id>/notify),
// and the worker (lib/build/job-runner.ts) emails them when the build is ready, when it stopped, and when it waits for their answer
// to a question. Uses the same SMTP settings as the sign-in codes (EMAIL_SERVER, EMAIL_FROM): no new service, no cost.
// The link in the email: STUDIO_PUBLIC_URL, else AUTH_URL / NEXTAUTH_URL when that is not a localhost address (a worker on a PC
// usually has AUTH_URL=http://localhost:3000 for local sign-in, so set STUDIO_PUBLIC_URL there).

export type BuildMailKind = "done" | "failed" | "question";
export type BuildMailInfo = { kind: "website" | "app"; idea: string; question?: string; minutes?: number; message?: string };
type Env = Record<string, string | undefined>;

/** The studio's public address for links, or null (no link rather than a link to localhost). */
export function studioLink(env: Env): string | null {
  const raw = (env.STUDIO_PUBLIC_URL || env.AUTH_URL || env.NEXTAUTH_URL || "").trim().replace(/\/+$/, "");
  if (!/^https?:\/\//.test(raw) || /\/\/(localhost|127\.|0\.0\.0\.0|\[::1\])/.test(raw)) return null;
  return `${raw}/orchestrate`;
}

export const emailConfigured = (env: Env): boolean => !!(env.EMAIL_SERVER?.trim() && env.EMAIL_FROM?.trim());

/** The idea in a few words, for the subject ("A website for Sunrise Bakery, a small bakery in Pune..."). */
const shortIdea = (idea: string) => {
  const first = idea.split("\n")[0].replace(/\s+/g, " ").trim();
  return first.length > 70 ? `${first.slice(0, 70)}...` : first || "your idea";
};

/** Subject and plain text of one email. Plain text only: nothing from the idea can turn into HTML or a link. */
export function buildEmail(what: BuildMailKind, info: BuildMailInfo, env: Env): { subject: string; text: string } {
  const thing = info.kind === "app" ? "app" : "website";
  const idea = shortIdea(info.idea);
  const link = studioLink(env);
  const open = link ? `Open Build Core: ${link}` : "Open Build Core to see it.";
  if (what === "done") {
    return { subject: `Your ${thing} is ready: ${idea}`, text: `Good news: your ${thing} is built and passed its checks.\n\nIdea: ${idea}\n\n${open}\nYou find it under History.\n\n- Build Core` };
  }
  if (what === "question") {
    const mins = Math.max(1, Math.round(info.minutes ?? 10));
    return {
      subject: `Your ${thing} build has a question for you`,
      text: `Your build is waiting for your answer:\n\n"${(info.question ?? "").slice(0, 500)}"\n\nAnswer within ${mins} minutes in Build Core. If there is no answer by then, the build takes the safe choice by itself.\n\n${open}\n\n- Build Core`,
    };
  }
  return {
    subject: `Your ${thing} build stopped: ${idea}`,
    text: `Your ${thing} build did not finish.\n\n${(info.message ?? "The build stopped.").slice(0, 600)}\n\nYour tokens were returned. If code was written, it is kept as a draft under History.\n\n${open}\n\n- Build Core`,
  };
}
