import { needsConsent } from "@/lib/consent";
import { auth } from "@/auth";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { isDebugAdmin } from "@/lib/debug-agent";
import EditorClient from "./EditorClient";
import { parseBuildKind } from "@/lib/app-mode";

// Always rendered for the person who is signed in right now, never served from a cache.
export const dynamic = "force-dynamic";

export default async function OrchestratePage({ searchParams }: { searchParams: Promise<{ kind?: string | string[] }> }) {
  const session = await auth();

  // Signed in but the email code was not entered yet: go to the verification page.
  if ((session?.user as { pendingVerification?: boolean } | undefined)?.pendingVerification) {
    redirect("/verify");
  }

  if (!session?.user?.id && !session?.user?.email) {
    redirect("/");
  }

  // The account is found by its id (an email can never point to the wrong person).
  const dbUser = session.user.id
    ? await db.user.findUnique({ where: { id: session.user.id } })
    : await db.user.findUnique({ where: { email: session.user.email! } });

  // The login cookie points to an account that is not in this database (deleted / other DB):
  // send them to log in again instead of a consent page that can never save.
  if (!dbUser) {
    redirect("/?error=SessionExpired");
  }
  // the current terms, privacy notice and "18 or older" (lib/consent.ts): an acceptance of older terms asks again
  if (needsConsent(dbUser)) {
    redirect("/terms-consent");
  }

  return (
    <EditorClient
      userName={dbUser.name || dbUser.email.split("@")[0] || "Developer"}
      userEmail={dbUser.email}
      userImage={dbUser.image}
      isAdmin={isDebugAdmin(dbUser.email)}
      initialKind={parseBuildKind((await searchParams).kind)}
    />
  );
}