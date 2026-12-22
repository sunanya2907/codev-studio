import Link from "next/link";
import { TERMS_VERSION, activityRetentionDays } from "@/lib/consent";
import { legalDetails } from "@/lib/legal";

export const dynamic = "force-dynamic"; // business details and retention come from settings

// The studio's privacy notice (India: Digital Personal Data Protection Act 2023, section 5, and DPDP Rules 2025, rule 3).
// It must say what is collected, why, who receives it, how long it is kept, the person's rights and how to use them. Keep it in
// step with the code: tests/privacy-consent.test.ts checks the parts the law asks for.
export default function PrivacyPage() {
  const legal = legalDetails();
  const days = activityRetentionDays();
  const contact = legal.grievanceEmail ?? legal.email;
  const h2 = "text-lg font-semibold text-white mb-2";
  const mail = (e: string | null) => (e ? <a href={`mailto:${e}`} className="text-emerald-400 underline">{e}</a> : <span>our contact address</span>);
  return (
    <main className="min-h-screen bg-[#060908] text-slate-300 py-16 px-6">
      <div className="max-w-3xl mx-auto bg-[#0C110F] border border-white/10 rounded-2xl p-8 md:p-12 shadow-2xl">
        <div className="flex items-center justify-between border-b border-white/10 pb-6 mb-8">
          <div>
            <span className="text-xs font-semibold uppercase tracking-widest text-emerald-400">BUILD_CORE LEGAL</span>
            <h1 className="text-3xl font-bold text-white mt-1">Privacy Notice</h1>
            <p className="text-xs text-slate-400 mt-1">Version {TERMS_VERSION}</p>
          </div>
          <Link href="/orchestrate" className="px-4 py-2 rounded-lg bg-white/5 hover:bg-white/10 text-sm text-white border border-white/10 transition">
            ← Back to App
          </Link>
        </div>

        <div className="space-y-6 text-sm leading-relaxed">
          <section>
            <h2 className={h2}>1. Who we are</h2>
            <p>
              {legal.name}
              {legal.address ? `, ${legal.address}` : ""} runs Build_Core and decides how your personal data is used (the &quot;Data Fiduciary&quot; under
              India&apos;s Digital Personal Data Protection Act, 2023). Questions about this notice: {mail(legal.email)}.
            </p>
          </section>

          <section>
            <h2 className={h2}>2. What we collect</h2>
            <ul className="list-disc pl-5 space-y-1.5">
              <li><strong>Account:</strong> your name, email address and profile picture (from Google if you sign in with Google), your password only as a secure hash, and short-lived email verification codes (also hashed).</li>
              <li><strong>Plan and payments:</strong> your plan, token balance and the payment references Razorpay or Stripe send us. We never receive your card or bank details.</li>
              <li><strong>Your content:</strong> your prompts and answers, files you attach, the text of voice conversations (your browser turns speech into text; in Chrome this is done by Google&apos;s speech service), the projects we generate for you, their versions, and the check results and screenshots of your generated websites.</li>
              <li><strong>Use and security:</strong> your IP address, approximate location (country, region, city), browser and device, sign-in times, what you do and type in the studio, AI usage counts, and error reports (with passwords and keys removed).</li>
              <li><strong>Your choices:</strong> when you accepted these terms and whether you allowed us to use your prompts to improve Build_Core.</li>
              <li><strong>Keys you give us to publish your website</strong> (GitHub, hosting and database providers) are used for that request only and are not stored.</li>
            </ul>
          </section>

          <section>
            <h2 className={h2}>3. Why we use it</h2>
            <ul className="list-disc pl-5 space-y-1.5">
              <li><strong>To provide Build_Core</strong> (with your consent, given on the page before the studio): your account, generating, checking, storing and delivering your websites, and support.</li>
              <li><strong>Payments, invoices and tax records</strong>, because the law requires them.</li>
              <li><strong>Security:</strong> to stop abuse and fraud (for example rate limits on sign-in), to keep the service working and to fix errors.</li>
              <li><strong>Emails you need:</strong> verification codes and important notices about your account. No marketing emails without your separate consent.</li>
              <li><strong>Only if you choose it, to improve Build_Core:</strong> we may use your prompts, with personal details removed, to improve our service, including to test or train our own AI. Prompts about children or health are never used, and neither is the code or text written by our AI providers. This is off unless you switch it on, and you can switch it off at any time.</li>
            </ul>
          </section>

          <section>
            <h2 className={h2}>4. Who receives it</h2>
            <p className="mb-2">Only the companies that run parts of Build_Core for us, each for that job alone:</p>
            <ul className="list-disc pl-5 space-y-1.5">
              <li><strong>AI providers</strong> (Google, Anthropic, OpenAI): your prompts and project text, to generate and repair your websites. We use their paid business services, under which they do not use your content to train their models.</li>
              <li><strong>Hosting, database and storage providers</strong> that run our servers and keep our data.</li>
              <li><strong>Razorpay and Stripe</strong>, for payments.</li>
              <li><strong>Our email provider</strong>, to send the emails above.</li>
              <li><strong>Google</strong>, if you sign in with Google.</li>
              <li><strong>Services you choose</strong>, such as GitHub or a hosting provider, when you ask us to publish your website there.</li>
            </ul>
            <p className="mt-2">We do not sell your personal data and we do not show you advertising. We share data with authorities only when the law requires it.</p>
          </section>

          <section>
            <h2 className={h2}>5. Data outside India</h2>
            <p>Some of these providers (for example the AI providers) process data outside India. We do not send data to any country the Government of India has restricted.</p>
          </section>

          <section>
            <h2 className={h2}>6. How long we keep it</h2>
            <ul className="list-disc pl-5 space-y-1.5">
              <li><strong>Account, content and projects:</strong> while your account exists. When you ask us to delete your account, we delete them within 30 days.</li>
              <li><strong>Activity and sign-in records:</strong> {days} days, then deleted automatically.</li>
              <li><strong>Error reports:</strong> one year after the error was last seen.</li>
              <li><strong>Screenshots of generated websites:</strong> 90 days.</li>
              <li><strong>Payment and invoice records:</strong> as long as Indian tax law requires.</li>
              <li><strong>Records of your choices:</strong> while your account exists, so we can show what you agreed to.</li>
            </ul>
          </section>

          <section className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/30">
            <h2 className="text-lg font-semibold text-emerald-300 mb-2">7. Your rights</h2>
            <ul className="list-disc pl-5 space-y-1.5 text-slate-200">
              <li><strong>See</strong> a summary of the personal data we hold about you and who we shared it with.</li>
              <li><strong>Correct, complete or update</strong> your data.</li>
              <li><strong>Erase</strong> your data and close your account.</li>
              <li><strong>Withdraw consent</strong> as easily as you gave it. Switch &quot;improve Build_Core&quot; off in <Link href="/account/privacy" className="text-emerald-300 underline">Privacy &amp; data</Link>. To withdraw consent to the service itself, ask us to close your account.</li>
              <li><strong>Nominate</strong> someone to use these rights for you if you die or cannot act.</li>
              <li><strong>Complain</strong> to our Grievance Officer, and if you are not satisfied, to the Data Protection Board of India.</li>
            </ul>
            <p className="mt-2 text-slate-200">To use any of these rights, write to {mail(contact)} from the email address of your account. We reply within 30 days.</p>
          </section>

          <section>
            <h2 className={h2}>8. Children</h2>
            <p>Build_Core is only for people who are 18 or older. If we learn that an account belongs to someone younger, we close it and delete its data.</p>
          </section>

          <section>
            <h2 className={h2}>9. Security</h2>
            <p>
              We use encrypted connections (HTTPS), store passwords only as hashes, keep keys in a secret store, limit who in our team can see data,
              and check every generated website in a separate, throw-away environment. If a breach affects your data, we tell you and the Data
              Protection Board of India as the law requires.
            </p>
          </section>

          <section>
            <h2 className={h2}>10. Cookies</h2>
            <p>We use only the cookies needed to keep you signed in and to make payments work. We use no advertising or analytics trackers.</p>
          </section>

          <section>
            <h2 className={h2}>11. Changes and contact</h2>
            <p>
              When this notice changes in a way that matters, we show it to you again before you continue. Grievance Officer:{" "}
              {legal.grievanceOfficer ?? "Grievance Officer"}, {mail(contact)}. We acknowledge complaints within 48 hours.
            </p>
          </section>
        </div>
      </div>
    </main>
  );
}
