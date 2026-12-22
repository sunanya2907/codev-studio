import Link from "next/link";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { db } from "@/lib/db";
import { documentsOfBuild, parseVerification } from "@/lib/docs";
import { appNameFromSpec } from "@/lib/project";
import DocumentsView from "@/components/DocumentsView";

export const dynamic = "force-dynamic"; // per-user data
export const metadata = { title: "Documents | Build_Core", robots: { index: false } };

function Notice({ children }: { children: React.ReactNode }) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-[#0A120F] p-6 text-slate-200">
      <div className="max-w-md rounded-xl border border-slate-800 bg-slate-900/60 p-6 text-center text-sm">
        {children}
        <Link href="/orchestrate" className="mt-4 inline-block text-emerald-300 underline">Back to the editor</Link>
      </div>
    </main>
  );
}

// The documents of one build (lib/docs): only its owner, only on a paid plan, only when the build has finished.
export default async function DocumentsPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session?.user?.id) redirect("/");
  const id = (await params).id.slice(0, 64);
  const [me, row] = await Promise.all([
    db.user.findUnique({ where: { id: session.user.id }, select: { tier: true } }),
    db.generationHistory.findFirst({ where: { id, userId: session.user.id } }),
  ]);
  if (!row) return <Notice><p>This build was not found.</p></Notice>;
  if (!me || me.tier === "FREE") return <Notice><p>Project documents (requirements, diagrams, test and security reports) are part of the paid plans.</p></Notice>;
  if (row.status !== "DONE") return <Notice><p>The documents are made when the build has finished.</p></Notice>;
  const shots = (parseVerification(row.verification)?.proof ?? []).map((p, i) => ({ n: i + 1, title: p.title, route: p.route }));
  return <DocumentsView appName={appNameFromSpec(row.spec)} docs={documentsOfBuild(row)} buildId={row.id} shots={shots} />;
}
