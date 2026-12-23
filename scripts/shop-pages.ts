// The PAGES of the reference shop (scripts/shop-project.ts), written the way a correct build must be (UX_RULES and SHOP_RULES in
// lib/quality.ts: client components, useCart from @/lib/cart, AuthShell, the data-* test markers), plus variants with exactly ONE
// realistic flaw each, which the browser tester (sandbox/browser.mjs) must catch.
export type BrowserVariant = "shop-cart-local" | "shop-no-add-detail" | "shop-modal-no-close" | "shop-early-clear" | "shop-cart-memory" | "shop-badge-stuck";
export const BROWSER_VARIANTS: BrowserVariant[] = ["shop-cart-local", "shop-no-add-detail", "shop-modal-no-close", "shop-early-clear", "shop-cart-memory", "shop-badge-stuck"];

/**
 * The same shop from an AI that ignored the marker rule and uses other words: no data-* markers in its pages. "shop-unmarked" is correct
 * and must pass every check (by text); "shop-unmarked-no-add" has a real flaw that may only count as medium.
 * "shop-other-design" is correct too and must pass everything: see otherDesign().
 */
export type DesignVariant = "shop-unmarked" | "shop-unmarked-no-add" | "shop-other-design";
const unmark = (source: string) =>
  source
    .replace(/ data-(?:cart-[a-z]+|checkout-submit|close)(?:=\{[^}]*\})?/g, "")
    .replace(/Add to cart/g, "Add to bag")
    .replace(/"Place order"/g, '"Confirm order"')
    .replace(/aria-label="Increase quantity"/g, 'aria-label="One more"')
    .replace(/aria-label="Decrease quantity"/g, 'aria-label="One less"');

/** A cart store without localStorage: it survives client-side navigation and is lost on a reload (shop-cart-memory). */
export const MEMORY_CART = `"use client";
import { useSyncExternalStore } from "react";
export type CartItem = { id: string; name: string; price: number; image?: string; qty: number; variant?: string };
const EMPTY: CartItem[] = [];
let state: CartItem[] = EMPTY;
const subs = new Set<() => void>();
const commit = (next: CartItem[]) => { state = next; subs.forEach((f) => f()); };
export const cart = {
  add(item: Omit<CartItem, "qty">, qty = 1) {
    commit(state.some((i) => i.id === item.id) ? state.map((i) => (i.id === item.id ? { ...i, qty: Math.min(99, i.qty + qty) } : i)) : [...state, { ...item, qty }]);
  },
  setQty(id: string, qty: number) { commit(qty < 1 ? state.filter((i) => i.id !== id) : state.map((i) => (i.id === id ? { ...i, qty: Math.min(99, qty) } : i))); },
  remove(id: string) { commit(state.filter((i) => i.id !== id)); },
  clear() { commit([]); },
};
export function useCart() {
  const items = useSyncExternalStore((cb) => { subs.add(cb); return () => { subs.delete(cb); }; }, () => state, () => EMPTY);
  return { items, count: items.reduce((n, i) => n + i.qty, 0), total: items.reduce((s, i) => s + i.price * i.qty, 0), add: cart.add, setQty: cart.setQty, remove: cart.remove, clear: cart.clear };
}
`;

const BTN = "inline-flex h-11 items-center rounded-lg bg-indigo-600 px-4 font-medium text-white disabled:opacity-50";
const GHOST = "inline-flex h-11 items-center rounded-lg border border-white/20 px-4";
const INPUT = "block h-11 w-full rounded-lg border border-white/20 bg-transparent px-3 text-base";

type AuthPage = { name: string; title: string; endpoint: string; fields: [key: string, label: string, type: string, auto: string][]; button: string; after: string; links: string; token?: boolean };

const authPage = (o: AuthPage) => {
  const secret = o.fields.some((f) => f[2] === "password");
  // Next wants <Suspense> around a page that reads its address (?next=, ?token=), so this form appears a moment later than the page.
  const late = o.token || o.after.includes("params.");
  const fields = o.fields.map(
    ([k, label, type, auto]) => `            <label className="block">${label}
              <input name="${k}" type=${type === "password" ? `{show ? "text" : "password"}` : `"${type}"`} autoComplete="${auto}" required value={form.${k}} onChange={(e) => setForm({ ...form, ${k}: e.target.value })} className="${INPUT}" />
            </label>`
  );
  return `"use client";
import { ${late ? "Suspense, " : ""}useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter${late ? ", useSearchParams" : ""} } from "next/navigation";
import AuthShell from "@/components/AuthShell";
import { api } from "@/lib/api";

${late ? `export default function ${o.name}Page() {
  return <Suspense fallback={null}><${o.name} /></Suspense>;
}

` : "export default "}function ${o.name}() {
  const router = useRouter();
${late ? "  const params = useSearchParams();\n" : ""}  const [form, setForm] = useState<Record<string, string>>({ ${o.fields.map(([k]) => `${k}: ""`).join(", ")} });
${secret ? "  const [show, setShow] = useState(false);\n" : ""}  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    setDone("");
    try {
      await api("${o.endpoint}", { method: "POST", body: ${o.token ? `{ ...form, token: params.get("token") ?? "" }` : "form"} });
      ${o.after}
    } catch (err) {
      setError((err as Error).message);
    }
    setBusy(false);
  }
  return (
    <AuthShell>
      <main className="mx-auto max-w-sm space-y-4 px-6 py-24">
        <h1>${o.title}</h1>
        {done ? <p role="status">{done}</p> : (
          <form onSubmit={submit} className="space-y-3">
${fields.join("\n")}
            {error ? <p role="alert">{error}</p> : null}
            <button type="submit" disabled={busy} className="${BTN}">{busy ? "Please wait..." : "${o.button}"}</button>
${secret ? `            <button type="button" onClick={() => setShow(!show)}>{show ? "Hide password" : "Show password"}</button>\n` : ""}          </form>
        )}
        <p className="space-x-3">${o.links}<Link href="/">Back to home</Link></p>
      </main>
    </AuthShell>
  );
}
`;
};

const API = `export async function api<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await fetch(path, {
    method: init?.method ?? "GET",
    credentials: "include",
    headers: init?.body === undefined ? undefined : { "Content-Type": "application/json" },
    body: init?.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error || "Something went wrong");
  return data as T;
}
export const money = (minor: number) => "INR " + (minor / 100).toFixed(2);
export type Product = { id: string; name: string; description: string; price: number; stock: number; imageUrl?: string | null; category: string };
export type Order = { id: string; status: string; total: number; items: { id: string; name: string; unitPrice: number; qty: number }[] };
`;

const navbar = (stuck: boolean) => `"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ShoppingCart } from "lucide-react";
import { useCart } from "@/lib/cart";
import { api } from "@/lib/api";

export default function Navbar({ extra = 0 }: { extra?: number }) {
  const router = useRouter();
  const cart = useCart();
  const [user, setUser] = useState<{ name: string } | null>(null);
  useEffect(() => { api<{ user: { name: string } | null }>("/api/auth/me").then((d) => setUser(d.user)).catch(() => {}); }, []);
${stuck
    ? `  // takes the number once when the page opens: it never follows the cart
  const [first] = useState(cart.count);
  const count = first + extra;`
    : `  const count = cart.count + extra;`}
  async function logout() {
    await api("/api/auth/logout", { method: "POST" }).catch(() => {});
    setUser(null);
    router.push("/");
  }
  return (
    <nav className="flex items-center gap-4 border-b border-white/10 p-4">
      <Link href="/">Corner Shop</Link>
      <Link href="/products">Products</Link>
      {user ? <><Link href="/orders">Orders</Link><button type="button" onClick={logout}>Log out</button></> : <Link href="/login">Login</Link>}
      <Link href="/cart" className="ml-auto inline-flex items-center gap-2" aria-label={"Cart, " + count + " items"}>
        <ShoppingCart className="h-5 w-5" aria-hidden="true" />
        <span data-cart-count={count}>{count}</span>
      </Link>
    </nav>
  );
}
`;

const ADD_BUTTON = `"use client";
import { useState } from "react";
import { useCart } from "@/lib/cart";
import type { Product } from "@/lib/api";

export default function AddToCart({ product, onAdd }: { product: Product; onAdd?: (p: Product) => void }) {
  const { add } = useCart();
  const [added, setAdded] = useState(false);
  if (product.stock < 1) return <button type="button" disabled data-cart-add={product.id} className="${BTN}">Out of stock</button>;
  return (
    <button
      type="button"
      data-cart-add={product.id}
      className="${BTN}"
      onClick={() => {
        if (onAdd) onAdd(product);
        else add({ id: product.id, name: product.name, price: product.price, image: product.imageUrl ?? undefined });
        setAdded(true);
        setTimeout(() => setAdded(false), 1200);
      }}
    >
      {added ? "Added" : "Add to cart"}
    </button>
  );
}
`;

const CARD = `"use client";
import Link from "next/link";
import AddToCart from "@/components/AddToCart";
import { money, type Product } from "@/lib/api";

export default function ProductCard({ product, onAdd }: { product: Product; onAdd?: (p: Product) => void }) {
  return (
    <li className="space-y-2 rounded-xl border border-white/10 p-4">
      <h3><Link href={"/products/" + product.id}>{product.name}</Link></h3>
      <p>{money(product.price)}</p>
      <AddToCart product={product} onAdd={onAdd} />
    </li>
  );
}
`;

const modal = (noClose: boolean) => `"use client";
import { useEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";

export default function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const close = useRef(onClose);
  useEffect(() => { close.current = onClose; }, [onClose]);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close.current(); };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
      before?.focus();
    };
  }, []);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={title} className="w-full max-w-sm space-y-4 rounded-xl border border-white/10 bg-slate-900 p-5" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <h2>{title}</h2>
${noClose ? `          <X className="h-5 w-5" aria-hidden="true" />` : `          <button type="button" data-close aria-label="Close" onClick={onClose}><X className="h-5 w-5" aria-hidden="true" /></button>`}
        </div>
        {children}
      </div>
    </div>
  );
}
`;

const productList = (o: { name: string; before: string; head: string; after?: string; list: string; nav?: string; onAdd?: string }) => `"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import Navbar from "@/components/Navbar";
import ProductCard from "@/components/ProductCard";
import { api, type Product } from "@/lib/api";

export default function ${o.name}() {
  const [products, setProducts] = useState<Product[] | null>(null);
  const [error, setError] = useState("");
${o.before}  useEffect(() => { api<{ products: Product[] }>("/api/products").then((d) => setProducts(d.products ?? [])).catch((e: Error) => setError(e.message)); }, []);
  return (
    <>
      <Navbar${o.nav ?? ""} />
      <main className="space-y-6 p-6">
        ${o.head}
        {error ? <p role="alert">{error}</p> : !products ? <p>Loading...</p> : !products.length ? <p>No products yet.</p> : (
          <ul className="grid gap-4 sm:grid-cols-3">{${o.list}.map((p) => <ProductCard key={p.id} product={p}${o.onAdd ?? ""} />)}</ul>
        )}
      </main>
    </>
  );
}
`;

const detail = (noAdd: boolean) => `"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import Navbar from "@/components/Navbar";
${noAdd ? "" : `import AddToCart from "@/components/AddToCart";\n`}import { api, money, type Product } from "@/lib/api";

export default function ProductPage() {
  const { id } = useParams<{ id: string }>();
  const [product, setProduct] = useState<Product | null>(null);
  const [error, setError] = useState("");
  useEffect(() => { api<{ product: Product }>("/api/products/" + encodeURIComponent(id)).then((d) => setProduct(d.product)).catch((e: Error) => setError(e.message)); }, [id]);
  return (
    <>
      <Navbar />
      <main className="space-y-4 p-6">
        <Link href="/products">Back to products</Link>
        {error ? <p role="alert">{error}</p> : !product ? <p>Loading...</p> : (
          <>
            <h1>{product.name}</h1>
            <p>{product.description}</p>
            <p>{money(product.price)}</p>
${noAdd ? "" : `            <AddToCart product={product} />\n`}          </>
        )}
      </main>
    </>
  );
}
`;

const CART_PAGE = `"use client";
import { useState } from "react";
import Link from "next/link";
import Navbar from "@/components/Navbar";
import Modal from "@/components/Modal";
import { useCart } from "@/lib/cart";
import { money } from "@/lib/api";

export default function CartPage() {
  const { items, total, setQty, remove, clear } = useCart();
  const [confirm, setConfirm] = useState(false);
  return (
    <>
      <Navbar />
      <main className="space-y-6 p-6">
        <Link href="/products">Continue shopping</Link>
        <h1>Your cart</h1>
        {!items.length ? <p>Your cart is empty.</p> : (
          <>
            <ul className="space-y-3">
              {items.map((i) => (
                <li key={i.id} data-cart-line={i.id} className="flex items-center gap-4">
                  <span>{i.name}</span>
                  <span>{money(i.price)}</span>
                  <span data-cart-qty={i.qty} className="inline-flex items-center gap-2">
                    <button type="button" aria-label="Decrease quantity" disabled={i.qty <= 1} onClick={() => setQty(i.id, i.qty - 1)}>-</button>
                    <span>{i.qty}</span>
                    <button type="button" aria-label="Increase quantity" disabled={i.qty >= 99} onClick={() => setQty(i.id, i.qty + 1)}>+</button>
                  </span>
                  <span>{money(i.price * i.qty)}</span>
                  <button type="button" data-cart-remove={i.id} onClick={() => remove(i.id)}>Remove</button>
                </li>
              ))}
            </ul>
            <p>Subtotal {money(total)}</p>
            <button type="button" className="${GHOST}" onClick={() => setConfirm(true)}>Clear cart</button>
            <Link href="/checkout" className="${BTN}">Proceed to checkout</Link>
          </>
        )}
        {confirm ? (
          <Modal title="Clear the cart?" onClose={() => setConfirm(false)}>
            <p>All items will be removed.</p>
            <button type="button" className="${GHOST}" onClick={() => { clear(); setConfirm(false); }}>Yes, clear it</button>
          </Modal>
        ) : null}
      </main>
    </>
  );
}
`;

const checkout = (early: boolean) => `"use client";
import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import Navbar from "@/components/Navbar";
import { useCart } from "@/lib/cart";
import { api, money, type Order } from "@/lib/api";

const FIELDS = [
  ["name", "Full name", "name"], ["phone", "Phone", "tel"], ["line1", "Address", "address-line1"],
  ["city", "City", "address-level2"], ["state", "State", "address-level1"], ["pincode", "PIN code", "postal-code"],
] as const;

export default function Checkout() {
  const router = useRouter();
  const { items, total, clear } = useCart();
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [shipping, setShipping] = useState<Record<string, string>>({ name: "", phone: "", line1: "", city: "", state: "", pincode: "" });
  useEffect(() => {
    api<{ user: unknown }>("/api/auth/me").then((d) => (d.user ? setReady(true) : router.replace("/login?next=/checkout"))).catch(() => router.replace("/login?next=/checkout"));
  }, [router]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || !items.length) return;
    setBusy(true);
    setError("");
    const lines = items.map((i) => ({ productId: i.id, qty: i.qty }));
${early ? "    clear(); // empties the cart before the server has said yes\n" : ""}    try {
      const { order } = await api<{ order: Order }>("/api/orders", { method: "POST", body: { items: lines, shipping } });
${early ? "" : "      clear();\n"}      router.push("/orders/" + order.id);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }
  return (
    <>
      <Navbar />
      <main className="mx-auto max-w-md space-y-4 p-6">
        <Link href="/cart">Back to cart</Link>
        <h1>Checkout</h1>
        {!ready ? <p>Loading...</p> : !items.length && !busy && !error ? <p>Your cart is empty.</p> : (
          <form onSubmit={submit} className="space-y-3">
            {FIELDS.map(([key, label, auto]) => (
              <label key={key} className="block">{label}
                <input name={key} autoComplete={auto} required value={shipping[key]} onChange={(e) => setShipping({ ...shipping, [key]: e.target.value })} className="${INPUT}" />
              </label>
            ))}
            <p>Total {money(total)}</p>
            {error ? <p role="alert">{error}</p> : null}
            <button type="submit" data-checkout-submit disabled={busy} className="${BTN}">{busy ? "Placing order..." : "Place order"}</button>
          </form>
        )}
      </main>
    </>
  );
}
`;

const ORDERS = `"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import Navbar from "@/components/Navbar";
import { api, money, type Order } from "@/lib/api";

export default function Orders() {
  const router = useRouter();
  const [orders, setOrders] = useState<Order[] | null>(null);
  useEffect(() => { api<{ orders: Order[] }>("/api/orders").then((d) => setOrders(d.orders ?? [])).catch(() => router.replace("/login?next=/orders")); }, [router]);
  return (
    <>
      <Navbar />
      <main className="space-y-4 p-6">
        <Link href="/">Back to home</Link>
        <h1>Your orders</h1>
        {!orders ? <p>Loading...</p> : !orders.length ? <p>No orders yet.</p> : <ul>{orders.map((o) => <li key={o.id}><Link href={"/orders/" + o.id}>{o.id}</Link> {o.status} {money(o.total)}</li>)}</ul>}
      </main>
    </>
  );
}
`;

const ORDER = `"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import Navbar from "@/components/Navbar";
import { api, money, type Order } from "@/lib/api";

export default function OrderPage() {
  const { id } = useParams<{ id: string }>();
  const [order, setOrder] = useState<Order | null>(null);
  const [error, setError] = useState("");
  useEffect(() => { api<{ order: Order }>("/api/orders/" + encodeURIComponent(id)).then((d) => setOrder(d.order)).catch((e: Error) => setError(e.message)); }, [id]);
  return (
    <>
      <Navbar />
      <main className="space-y-4 p-6">
        <Link href="/orders">Back to orders</Link>
        {error ? <p role="alert">{error}</p> : !order ? <p>Loading...</p> : (
          <>
            <h1>Thank you for your order</h1>
            <p>Order number {order.id}</p>
            <p>{order.status}</p>
            <p>Total {money(order.total)}</p>
          </>
        )}
      </main>
    </>
  );
}
`;

const simple = (name: string, title: string) => `"use client";
import Link from "next/link";
import Navbar from "@/components/Navbar";

export default function ${name}() {
  return (<><Navbar /><main className="space-y-4 p-6"><Link href="/">Back to home</Link><h1>${title}</h1><Link href="/orders">Your orders</Link></main></>);
}
`;

/**
 * The correct shop with design choices that a browser check can misread: the add button only shows while the mouse is over the card, a
 * drawer opens after adding, the product page wants a size first, Remove asks in a dialog without a role, /cart recommends products,
 * every page has a search form, and the login page shows nothing until the server has answered.
 */
function otherDesign(pages: Record<string, string>): Record<string, string> {
  const edit = (path: string, changes: [from: string, to: string][]) => {
    for (const [from, to] of changes) {
      if (pages[path].split(from).length !== 2) throw new Error(`${path}: not exactly one ${from}`);
      pages[path] = pages[path].replace(from, () => to);
    }
  };
  edit("components/ProductCard.tsx", [
    ['<li className="', '<li className="group '],
    ["<AddToCart product={product} onAdd={onAdd} />", '<div className="opacity-0 transition focus-within:opacity-100 group-hover:opacity-100"><AddToCart product={product} onAdd={onAdd} /></div>'],
  ]);
  edit("components/AddToCart.tsx", [
    ['import { useState } from "react";\n', 'import { useState } from "react";\nimport { createPortal } from "react-dom";\nimport Link from "next/link";\nimport Modal from "@/components/Modal";\n'],
    ["const [added, setAdded] = useState(false);\n", "const [added, setAdded] = useState(false);\n  const [drawer, setDrawer] = useState(false);\n"],
    ["if (onAdd) onAdd(product);\n        else add(", "if (onAdd) return void onAdd(product);\n        add("],
    ["setAdded(true);\n", "setAdded(true);\n        setDrawer(true);\n"],
    ["  return (\n    <button\n", "  return (\n    <>\n    <button\n"],
    ["    </button>\n  );", '    </button>\n    {drawer ? createPortal(<Modal title="Added to your cart" onClose={() => setDrawer(false)}><p>{product.name}</p><Link href="/cart">Go to cart</Link></Modal>, document.body) : null}\n    </>\n  );'],
  ]);
  edit("components/Modal.tsx", [[' role="dialog" aria-modal="true" aria-label={title}', ""]]);
  edit("components/Navbar.tsx", [['      <Link href="/products">Products</Link>\n', '      <Link href="/products">Products</Link>\n      <form action="/products"><input type="search" name="q" aria-label="Search" /><button type="submit">Search</button></form>\n']]);
  edit("app/products/[id]/page.tsx", [
    ['const [error, setError] = useState("");\n', 'const [error, setError] = useState("");\n  const [size, setSize] = useState("");\n  const [note, setNote] = useState("");\n'],
    ["            <AddToCart product={product} />\n", `            <div role="radiogroup" aria-label="Size">{["S", "M"].map((s) => <button key={s} type="button" role="radio" aria-checked={size === s} onClick={() => { setSize(s); setNote(""); }}>{s}</button>)}</div>
            {note ? <p role="alert">{note}</p> : null}
            <AddToCart product={product} onAdd={size ? undefined : () => setNote("Please choose a size first.")} />\n`],
  ]);
  // pickup or delivery: the order body has a field that only accepts fixed values (z.enum, a Prisma enum), as real shops do
  edit("app/checkout/page.tsx", [
    ['pincode: "" });', 'pincode: "", fulfillmentType: "PICKUP" });'],
    ["            <p>Total {money(total)}</p>\n", `            <label className="block">Pickup or delivery
              <select name="fulfillmentType" value={shipping.fulfillmentType} onChange={(e) => setShipping({ ...shipping, fulfillmentType: e.target.value })}>
                <option value="PICKUP">Pickup from the shop</option>
                <option value="DELIVERY">Home delivery</option>
              </select>
            </label>
            <p>Total {money(total)}</p>\n`],
  ]);
  edit("app/cart/page.tsx", [
    ['import { useState } from "react";', 'import { useEffect, useState } from "react";'],
    ['import { money } from "@/lib/api";', 'import { api, money, type Product } from "@/lib/api";\nimport ProductCard from "@/components/ProductCard";'],
    ["const [confirm, setConfirm] = useState(false);\n", `const [confirm, setConfirm] = useState(false);
  const [asked, setAsked] = useState("");
  const [more, setMore] = useState<Product[]>([]);
  useEffect(() => { api<{ products: Product[] }>("/api/products").then((d) => setMore((d.products ?? []).slice(0, 4))).catch(() => {}); }, []);\n`],
    ["onClick={() => remove(i.id)}", "onClick={() => setAsked(i.id)}"],
    ["        {confirm ? (\n", `        <section><h2>You may also like</h2><ul className="grid gap-4 sm:grid-cols-3">{more.map((p) => <ProductCard key={p.id} product={p} />)}</ul></section>
        {asked ? (
          <Modal title="Take it out of the cart?" onClose={() => setAsked("")}>
            <button type="button" onClick={() => setAsked("")}>Keep it</button>
            <button type="button" onClick={() => { remove(asked); setAsked(""); }}>Take it out</button>
          </Modal>
        ) : null}
        {confirm ? (\n`],
  ]);
  edit("app/login/page.tsx", [
    ["import { Suspense, useState,", "import { Suspense, useEffect, useState,"],
    ['import AuthShell from "@/components/AuthShell";\n', 'import AuthShell from "@/components/AuthShell";\nimport Navbar from "@/components/Navbar";\n'],
    ["  const params = useSearchParams();\n", `  const params = useSearchParams();
  const [known, setKnown] = useState(false);
  useEffect(() => { // a spinner for at least 400 ms, so that it does not flicker
    Promise.all([api("/api/auth/me").catch(() => null), new Promise((r) => setTimeout(r, 400))]).then(() => setKnown(true));
  }, []);\n`],
    ["  return (\n    <AuthShell>\n", '  if (!known) return <div className="h-8 w-8 animate-spin rounded-full border-2" aria-hidden="true" />;\n  return (\n    <AuthShell>\n      <Navbar />\n'],
  ]);
  return pages;
}

/** Every page and component of the shop: path -> source. `v` = the variant (anything that is not a BrowserVariant = correct pages). */
export function shopPages(v: string): Record<string, string> {
  const pages = markedPages(v === "shop-unmarked-no-add" ? "shop-no-add-detail" : v);
  if (v === "shop-other-design") return otherDesign(pages);
  return v.startsWith("shop-unmarked") ? Object.fromEntries(Object.entries(pages).map(([path, source]) => [path, unmark(source)])) : pages;
}

function markedPages(v: string): Record<string, string> {
  const local = v === "shop-cart-local";
  const goNext = `const next = params.get("next") ?? "";
      router.push(next.startsWith("/") && !next.startsWith("//") ? next : "/dashboard");`;
  const email: AuthPage["fields"][number] = ["email", "Email", "email", "email"];
  const password = (auto: string): AuthPage["fields"][number] => ["password", "Password", "password", auto];
  const login = `<Link href="/login">Log in</Link>`;
  return {
    "lib/api.ts": API,
    "components/Navbar.tsx": navbar(v === "shop-badge-stuck"),
    "components/AddToCart.tsx": ADD_BUTTON,
    "components/ProductCard.tsx": CARD,
    "components/Modal.tsx": modal(v === "shop-modal-no-close"),
    "app/page.tsx": productList({ name: "Home", before: "", head: `<h1>Corner Shop</h1>\n        <Link href="/products">See all products</Link>\n        <h2>Featured</h2>`, list: "products.slice(0, 6)" }),
    "app/products/page.tsx": productList({
      name: "Products",
      before: local ? "  // this page keeps its own cart: the badge counts up here, but no other page knows about it\n  const [picked, setPicked] = useState<Product[]>([]);\n" : "",
      head: `<Link href="/">Back to home</Link>\n        <h1>Products</h1>`,
      list: "products",
      nav: local ? " extra={picked.length}" : "",
      onAdd: local ? " onAdd={(x) => setPicked((all) => [...all, x])}" : "",
    }),
    "app/products/[id]/page.tsx": detail(v === "shop-no-add-detail"),
    "app/cart/page.tsx": CART_PAGE,
    "app/checkout/page.tsx": checkout(v === "shop-early-clear"),
    "app/orders/page.tsx": ORDERS,
    "app/orders/[id]/page.tsx": ORDER,
    "app/dashboard/page.tsx": simple("Dashboard", "Your account"),
    "app/admin/page.tsx": simple("Admin", "Administration"),
    "app/login/page.tsx": authPage({ name: "Login", title: "Log in", endpoint: "/api/auth/login", fields: [email, password("current-password")], button: "Log in", after: goNext, links: `<Link href="/register">Create an account</Link><Link href="/forgot-password">Forgot password?</Link>` }),
    "app/register/page.tsx": authPage({ name: "Register", title: "Create an account", endpoint: "/api/auth/register", fields: [["name", "Name", "text", "name"], email, password("new-password")], button: "Register", after: goNext, links: login }),
    "app/forgot-password/page.tsx": authPage({ name: "ForgotPassword", title: "Forgot password", endpoint: "/api/auth/forgot-password", fields: [email], button: "Send link", after: `setDone("If an account exists for this email, a reset link is on its way.");`, links: login }),
    "app/reset-password/page.tsx": authPage({ name: "ResetPassword", title: "Choose a new password", endpoint: "/api/auth/reset-password", fields: [password("new-password")], button: "Save password", after: `setDone("Your password was changed.");\n      router.push("/login");`, links: login, token: true }),
    "app/admin/login/page.tsx": authPage({ name: "AdminLogin", title: "Administrator login", endpoint: "/api/auth/admin-login", fields: [email, password("current-password")], button: "Log in", after: `router.push("/admin");`, links: "" }),
  };
}
