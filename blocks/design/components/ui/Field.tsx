"use client";
// Form fields of the design system: a label, the input, a hint and an error, wired for screen readers. Written by Build_Core.
//   <Field label="Email" error={errors.email}><Input type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required /></Field>
import { Children, cloneElement, isValidElement, useId, type InputHTMLAttributes, type ReactElement, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from "react";

const control =
  "block w-full rounded-theme border border-border bg-background px-3 py-2 text-base text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/30 disabled:opacity-60 aria-[invalid=true]:border-danger";

export function Input({ className = "", ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={control + " min-h-11 " + className} {...rest} />;
}
export function Textarea({ className = "", rows = 4, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea rows={rows} className={control + " " + className} {...rest} />;
}
export function Select({ className = "", children, ...rest }: SelectHTMLAttributes<HTMLSelectElement> & { children: ReactNode }) {
  return (
    <select className={control + " min-h-11 " + className} {...rest}>
      {children}
    </select>
  );
}

type FieldProps = { label: string; hint?: string; error?: string | null; required?: boolean; className?: string; children?: ReactNode };

const CONTROLS = new Set<unknown>(["input", "textarea", "select", Input, Textarea, Select]);

/**
 * The input inside the field gets the label's id and the hint / error descriptions. Usually it is the only child; a field may also
 * hold more (a help line under the input, a show-password button in a wrapper): then the first input, text area or select, also
 * inside a wrapper, is the one, and everything else is shown as it is.
 */
function wire(children: ReactNode, props: Record<string, unknown>, done: { yes: boolean }): ReactNode {
  return Children.map(children, (child) => {
    if (done.yes || !isValidElement(child)) return child;
    const el = child as ReactElement<Record<string, unknown>>;
    if (CONTROLS.has(el.type)) {
      done.yes = true;
      return cloneElement(el, { ...props, required: props.required ?? el.props.required });
    }
    const inner = el.props.children as ReactNode;
    return inner === undefined || inner === null ? el : cloneElement(el, undefined, wire(inner, props, done));
  });
}

export default function Field({ label, hint, error, required, className = "", children }: FieldProps) {
  const id = useId();
  const hintId = hint ? id + "-hint" : undefined;
  const errorId = error ? id + "-error" : undefined;
  // a single control keeps its own id; otherwise the first control found
  const first = Children.toArray(children).find(isValidElement) as ReactElement<Record<string, unknown>> | undefined;
  const ownId = first && CONTROLS.has(first.type) ? (first.props.id as string) : undefined;
  const inputId = ownId || id;
  const done = { yes: false };
  const wired = wire(children, { id: inputId, "aria-invalid": error ? true : undefined, "aria-describedby": [errorId, hintId].filter(Boolean).join(" ") || undefined, required }, done);
  // no input, text area or select found (a custom control): it gets the id itself, as before
  let given = false;
  const control = done.yes
    ? wired
    : Children.map(children, (c) => {
        if (given || !isValidElement(c)) return c;
        given = true;
        return cloneElement(c as ReactElement<Record<string, unknown>>, { id: inputId, "aria-invalid": error ? true : undefined, "aria-describedby": [errorId, hintId].filter(Boolean).join(" ") || undefined });
      });
  return (
    <div className={"space-y-1.5 " + className}>
      <label htmlFor={inputId} className="block text-sm font-medium text-foreground">
        {label}
        {required && <span className="text-danger" aria-hidden="true"> *</span>}
      </label>
      {control}
      {hint && !error && (
        <p id={hintId} className="text-sm text-muted-foreground">
          {hint}
        </p>
      )}
      {error && (
        <p id={errorId} role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
