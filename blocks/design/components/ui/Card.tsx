// Cards of the design system. Written by Build_Core, not by the AI.
//   <Card><h3 className="font-heading text-lg">Title</h3><p className="text-muted-foreground">Text</p></Card>
import type { HTMLAttributes, ReactNode } from "react";

export default function Card({ className = "", children, ...rest }: HTMLAttributes<HTMLDivElement> & { children: ReactNode }) {
  return (
    <div className={"rounded-theme border border-border bg-surface p-5 text-foreground shadow-sm " + className} {...rest}>
      {children}
    </div>
  );
}
