import Link from "next/link";
import { PRO_PRICE_LABEL, STANDARD_PRICE_LABEL, TOKEN_PRICE_LABEL, usd } from "@/lib/plans";
import { TERMS_VERSION } from "@/lib/consent";
import { legalDetails } from "@/lib/legal";

export const dynamic = "force-dynamic"; // the business details come from settings (lib/legal.ts)

export default function TermsPage() {
  const legal = legalDetails();
  return (
    <main className="min-h-screen bg-[#060908] text-slate-300 py-16 px-6">
      <div className="max-w-3xl mx-auto bg-[#0C110F] border border-white/10 rounded-2xl p-8 md:p-12 shadow-2xl">
        <div className="flex items-center justify-between border-b border-white/10 pb-6 mb-8">
          <div>
            <span className="text-xs font-semibold uppercase tracking-widest text-emerald-400">BUILD_CORE LEGAL</span>
            <h1 className="text-3xl font-bold text-white mt-1">Terms and Conditions</h1>
            <p className="text-xs text-slate-400 mt-1">Version {TERMS_VERSION}</p>
          </div>
          <Link href="/orchestrate" className="px-4 py-2 rounded-lg bg-white/5 hover:bg-white/10 text-sm text-white border border-white/10 transition">
            ← Back to App
          </Link>
        </div>

        <div className="space-y-6 text-sm leading-relaxed">
          <section>
            <h2 className="text-lg font-semibold text-white mb-2">1. Acceptance of Terms</h2>
            <p>
              These Terms are an agreement between you and {legal.name}. You accept them, together with our{" "}
              <Link href="/privacy" className="text-emerald-400 underline">Privacy Notice</Link>, when you tick the boxes on the page shown before the
              studio. If you do not agree, please do not use Build_Core. When these Terms change in a way that matters, we show them to you again
              before you continue.
            </p>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-white mb-2">2. Description of Service</h2>
            <p>
              Build_Core is an AI-powered platform that uses several AI agents to write specifications, frontend interfaces, backend logic and
              database schemas, and checks the generated website before delivering it.
            </p>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-white mb-2">3. Accounts</h2>
            <ul className="list-disc pl-5 space-y-1">
              <li>You must be 18 years or older to use Build_Core.</li>
              <li>You can sign in with a Google account or with an email address and password.</li>
              <li>You are responsible for keeping your account secure and for what is done with it.</li>
              <li>You agree not to create several accounts to get extra free tokens.</li>
            </ul>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-white mb-2">4. Plans, Tokens, Payments and Refunds</h2>
            <ul className="list-disc pl-5 space-y-1">
              <li>
                <strong>Plans:</strong> Free ({usd(0)}), Standard ({STANDARD_PRICE_LABEL}), Pro ({PRO_PRICE_LABEL}) and Exclusive (custom). The pricing
                page shows what each plan includes and its price in your currency, with taxes.
              </li>
              <li><strong>Tokens:</strong> each build or change uses tokens from your balance, as shown before you start it.</li>
              <li><strong>Extra tokens:</strong> bought at {TOKEN_PRICE_LABEL} each and added to your balance straight away.</li>
              <li>
                <strong>Payments</strong> are processed by Razorpay or Stripe. We never see or store your card or bank details.
              </li>
              <li>
                <strong>Automatic refunds:</strong> if a build or a change fails our checks, or our service has a problem, the tokens it used are
                returned to your balance automatically.
              </li>
              <li>
                <strong>Refunds of payments:</strong> a plan or tokens you have started using are not refundable, except where the law requires it.
                If you were charged twice, charged for something you did not receive, or the service did not work as described, write to us within
                30 days and we will refund the payment to the original payment method.
              </li>
            </ul>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-white mb-2">5. Ownership of Generated Code</h2>
            <p>
              You own the source code, specifications and exported files generated from your prompts, and may use them commercially.{" "}
              {legal.name} keeps all rights in the Build_Core platform itself: its interface, rules, building blocks and agent orchestration.
            </p>
          </section>

          <section className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/30">
            <h2 className="text-lg font-semibold text-emerald-300 mb-2">6. Your Content and How We Use It</h2>
            <ul className="list-disc pl-5 space-y-1.5 text-slate-200">
              <li>
                <strong>To provide the service:</strong> we use your prompts, attachments and projects to generate, check, store and deliver your
                websites, and to give you support. Your prompts are sent to our AI providers (Google, Anthropic, OpenAI) for this. Under their
                business terms they do not use them to train their models.
              </li>
              <li>
                <strong>To improve Build_Core, only if you agree:</strong> this is a separate, optional choice, off unless you switch it on. If you
                do, we may use your prompts, with personal details removed, to improve Build_Core, including to test or train our own AI. Prompts
                about children or health are never used. You can switch it off at any time in Profile → Privacy &amp; data; from then on your
                prompts are not used for this.
              </li>
              <li>
                <strong>Never:</strong> we do not sell your data, and we do not use the code or text written by our AI providers to train any AI
                model.
              </li>
              <li>
                <strong>Please do not</strong> put passwords, keys, payment details or other people&apos;s personal data into prompts or
                attachments.
              </li>
              <li>
                The <Link href="/privacy" className="text-emerald-300 underline">Privacy Notice</Link> explains what we collect, why, how long we keep
                it, and your rights.
              </li>
            </ul>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-white mb-2">7. Acceptable Use</h2>
            <p>
              You agree not to generate malware, exploit code or other harmful software, not to build websites that break the law or harm others,
              not to try to extract our system prompts, and not to abuse or overload our services.
            </p>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-white mb-2">8. AI Output</h2>
            <p>
              Generated code is checked automatically, but automatic checks cannot find every problem. You are responsible for reviewing and
              testing the code, and for the legal requirements of your own website (for example its privacy notice and licences), before you
              publish it.
            </p>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-white mb-2">9. Liability and Termination</h2>
            <p>
              To the extent the law allows, {legal.name} is not liable for indirect or consequential losses arising from your use of Build_Core,
              and our total liability is limited to the amount you paid us in the 12 months before the claim. Nothing in these Terms limits rights
              you have under Indian consumer protection law that cannot be limited. We may suspend or close accounts that break these Terms, and
              tell you why.
            </p>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-white mb-2">10. Contact, Complaints and Governing Law</h2>
            <ul className="list-disc pl-5 space-y-1">
              <li>
                <strong>Business:</strong> {legal.name}
                {legal.address ? `, ${legal.address}` : ""}
              </li>
              {legal.email && (
                <li>
                  <strong>Customer care:</strong> <a href={`mailto:${legal.email}`} className="text-emerald-400 underline">{legal.email}</a>
                </li>
              )}
              <li>
                <strong>Grievance Officer:</strong> {legal.grievanceOfficer ?? "Grievance Officer"}
                {legal.grievanceEmail ? (
                  <>
                    , <a href={`mailto:${legal.grievanceEmail}`} className="text-emerald-400 underline">{legal.grievanceEmail}</a>
                  </>
                ) : null}
                . We acknowledge complaints within 48 hours and resolve them within one month.
              </li>
              <li>These Terms are governed by the laws of India.</li>
            </ul>
          </section>
        </div>
      </div>
    </main>
  );
}
