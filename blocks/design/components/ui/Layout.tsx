// Page building blocks: a centred container, page sections and a page header with a way back. Written by Build_Core.
//   <PageHeader title="Your orders" subtitle="Everything you ordered" back={{ href: "/dashboard", label: "Dashboard" }} actions={<ButtonLink href="/menu">Order again</ButtonLink>} />
// "description" works like subtitle and "action" like actions (the names other libraries use), so such a page still builds.   <Section><Container>...</Container></Section>
import Link from "next/link";
import type { ReactNode } from "react";

export function Container({ className = "", children }: { className?: string; children: ReactNode }) {
  return <div className={"mx-auto w-full max-w-6xl px-4 sm:px-6 lg:px-8 " + className}>{children}</div>;
}

export function Section({ className = "", tone = "plain", children, id }: { className?: string; tone?: "plain" | "surface" | "primary"; children: ReactNode; id?: string }) {
  const bg = tone === "surface" ? "bg-surface" : tone === "primary" ? "bg-primary text-primary-foreground" : "";
  return (
    <section id={id} className={"py-12 sm:py-16 " + bg + " " + className}>
      {children}
    </section>
  );
}

type HeaderProps = {
  title: ReactNode;
  subtitle?: ReactNode;
  /** the same as subtitle (the name other libraries use) */
  description?: ReactNode;
  back?: { href: string; label: string };
  actions?: ReactNode;
  /** the same as actions */
  action?: ReactNode;
  className?: string;
};

export function PageHeader({ title, subtitle, description, back, actions, action, className = "" }: HeaderProps) {
  const sub = subtitle ?? description;
  const right = actions ?? action;
  return (
    <div className={"border-b border-border bg-surface " + className}>
      <Container className="py-6 sm:py-8">
        {back && (
          <Link href={back.href} className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
            <span aria-hidden="true">←</span> Back to {back.label}
          </Link>
        )}
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="font-heading text-2xl font-bold tracking-tight sm:text-3xl">{title}</h1>
            {sub && <p className="mt-1 text-muted-foreground">{sub}</p>}
          </div>
          {right && <div className="flex flex-wrap gap-2">{right}</div>}
        </div>
      </Container>
    </div>
  );
}
