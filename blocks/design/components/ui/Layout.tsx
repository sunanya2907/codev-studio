// Page building blocks: a centred container, page sections and a page header with a way back. Written by Build_Core.
//   <PageHeader title="Your orders" back={{ href: "/dashboard", label: "Dashboard" }} />   <Section><Container>...</Container></Section>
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

export function PageHeader({ title, subtitle, back, actions }: { title: string; subtitle?: string; back?: { href: string; label: string }; actions?: ReactNode }) {
  return (
    <div className="border-b border-border bg-surface">
      <Container className="py-6 sm:py-8">
        {back && (
          <Link href={back.href} className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
            <span aria-hidden="true">←</span> Back to {back.label}
          </Link>
        )}
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="font-heading text-2xl font-bold tracking-tight sm:text-3xl">{title}</h1>
            {subtitle && <p className="mt-1 text-muted-foreground">{subtitle}</p>}
          </div>
          {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
        </div>
      </Container>
    </div>
  );
}
