// One plain email address: the only kind of address the studio makes an account for or sends a code to.
//
// nodemailer reads a "to" text as an address LIST. "a@x.com, b@y.com", a display name ("Name <a@x.com>"), a comment
// ("a@x.com (hi)"), a group ("team: a@x.com;") or a quoted part would each send the studio's email to people who never
// signed up. So an address must be a single name@domain without any of the characters those forms are made of
// (, ; : < > ( ) " \ [ ] and spaces). Letters of every language are allowed, in the name and in the domain (.भारत).

/** No real address is longer (RFC 5321). */
export const MAX_EMAIL_LENGTH = 254;

const NAME_PART = /^[\p{L}\p{M}\p{N}!#$%&'*+/=?^_`{|}~-]+$/u;
const DOMAIN_LABEL = /^[\p{L}\p{N}](?:[\p{L}\p{M}\p{N}-]*[\p{L}\p{M}\p{N}])?$/u;

export function isPlainEmail(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_EMAIL_LENGTH) return false;
  const at = value.indexOf("@");
  if (at <= 0 || at !== value.lastIndexOf("@")) return false;
  const name = value.slice(0, at);
  const labels = value.slice(at + 1).split(".");
  if (name.length > 64 || !name.split(".").every((part) => NAME_PART.test(part))) return false;
  if (labels.length < 2 || !labels.every((label) => label.length <= 63 && DOMAIN_LABEL.test(label))) return false;
  return !/^\d+$/.test(labels[labels.length - 1]); // "1.2.3.4" is not a domain
}
