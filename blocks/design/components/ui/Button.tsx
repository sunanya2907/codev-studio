// Buttons of the design system. Written by Build_Core, not by the AI.
//   <Button onClick={save} loading={saving}>Save</Button>   <Button variant="outline" type="submit">Send</Button>
//   <ButtonLink href="/products" variant="primary" size="lg">Shop now</ButtonLink>
import Link from "next/link";
import type { AnchorHTMLAttributes, ButtonHTMLAttributes, ReactNode } from "react";

export type Variant = "primary" | "secondary" | "outline" | "ghost" | "danger";
export type Size = "sm" | "md" | "lg";

const VARIANTS: Record<Variant, string> = {
  primary: "bg-primary text-primary-foreground hover:bg-primary/90",
  secondary: "bg-accent text-accent-foreground hover:bg-accent/80",
  outline: "border border-border bg-background text-foreground hover:bg-muted",
  ghost: "text-foreground hover:bg-muted",
  danger: "bg-danger text-white hover:bg-danger/90",
};
const SIZES: Record<Size, string> = {
  sm: "min-h-9 px-3 text-sm",
  md: "min-h-11 px-4 text-base",
  lg: "min-h-12 px-6 text-lg",
};

// the names other component libraries use, so a page written with them still builds
const VARIANT_ALIASES: Record<string, Variant> = { default: "primary", destructive: "danger", link: "ghost", subtle: "secondary", accent: "secondary", tertiary: "ghost", error: "danger" };
const SIZE_ALIASES: Record<string, Size> = { default: "md", icon: "sm", xs: "sm", small: "sm", medium: "md", large: "lg", xl: "lg" };
const toVariant = (v?: string): Variant => (!v ? "primary" : v in VARIANTS ? (v as Variant) : VARIANT_ALIASES[v.toLowerCase()] ?? "primary");
const toSize = (v?: string): Size => (!v ? "md" : v in SIZES ? (v as Size) : SIZE_ALIASES[v.toLowerCase()] ?? "md");

export const buttonClass = (variant: Variant | (string & {}) = "primary", size: Size | (string & {}) = "md", extra = "") =>
  "inline-flex items-center justify-center gap-2 rounded-theme font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-60 " +
  VARIANTS[toVariant(variant)] +
  " " +
  SIZES[toSize(size)] +
  (extra ? " " + extra : "");

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant | (string & {}); size?: Size | (string & {}); loading?: boolean; children?: ReactNode };

export default function Button({ variant = "primary", size = "md", loading = false, className = "", type = "button", disabled, children, ...rest }: ButtonProps) {
  return (
    <button type={type} disabled={disabled || loading} aria-busy={loading || undefined} className={buttonClass(variant, size, className)} {...rest}>
      {loading && <span className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" aria-hidden="true" />}
      {children}
    </button>
  );
}

type LinkProps = AnchorHTMLAttributes<HTMLAnchorElement> & { href: string; variant?: Variant | (string & {}); size?: Size | (string & {}); children?: ReactNode };

export function ButtonLink({ href, variant = "primary", size = "md", className = "", children, ...rest }: LinkProps) {
  return (
    <Link href={href} className={buttonClass(variant, size, className)} {...rest}>
      {children}
    </Link>
  );
}
