// Fields with a fixed list of values (z.enum on the site, a Prisma enum in the schema). A real Sunrise Bakery build (Dec 2026) failed
// "A signed-in customer can place an order" only because the tester sent fulfillmentType: "Journey test value" and the site rightly
// answered: Invalid enum value. Expected 'PICKUP' | 'DELIVERY', received 'Journey test value'. The Fixer then changed correct pages
// for 4 rounds. The real proof is in tests/journeys-real.test.ts ("shop-other-design" asks for pickup or delivery).
import { describe, expect, it } from "vitest";
import { PLACEHOLDER, contractShape, enumChoices, enumRetryBody, fillShape, hintChoices, joinSplitCells, parsePrismaSchema, placeholderPaths, runJourneys } from "../sandbox/journeys.mjs";
import { shopProject } from "../scripts/shop-project";

const ZOD = (values: string[], received: string) => `Invalid enum value. Expected ${values.map((v) => `'${v}'`).join(" | ")}, received '${received}'`;

describe("the journey tester sends allowed values for fixed-choice fields", () => {
  it("reads the enums of the project's schema, by field name and by enum name", () => {
    const schema = parsePrismaSchema(`model Order {\n  id String @id\n  fulfillmentType FulfillmentType @default(PICKUP)\n  status OrderStatus\n}\nenum FulfillmentType {\n  PICKUP\n  DELIVERY\n}\nenum OrderStatus {\n  PENDING\n  PAID\n}\nenum PaymentMode {\n  COD\n  UPI\n}`);
    const e = enumChoices(schema);
    expect(e.fulfillmenttype).toEqual(["PICKUP", "DELIVERY"]);
    expect(e.status).toEqual(["PENDING", "PAID"]);
    expect(e.paymentmode).toEqual(["COD", "UPI"]); // a body field named after its enum, with no model field of that name
  });

  it("reads a list of values written in the contract, and leaves type hints alone", () => {
    expect(hintChoices("PICKUP DELIVERY")).toEqual(["PICKUP", "DELIVERY"]); // `"PICKUP" | "DELIVERY"` as parseShape reads it
    expect(hintChoices("SMALL | MEDIUM | LARGE")).toEqual(["SMALL", "MEDIUM", "LARGE"]);
    for (const h of ["string", "", "number", "ISO date", "UUID", "string (min 8)", "INR UPI"]) expect(hintChoices(h), h).toBeNull();
  });

  it("the bakery's order body: the contract says only `string`, the schema has the enum, the value sent is PICKUP", () => {
    const files = shopProject("shop-other-design").files;
    const spec = files.find((f) => f.path === "SRS.md")!.content;
    const schema = parsePrismaSchema(files.find((f) => f.path === "prisma/schema.prisma")!.content);
    const shape = contractShape(spec, "POST", "/api/orders");
    expect((shape as { shipping: Record<string, { hint: string }> }).shipping.fulfillmentType).toEqual({ hint: "string" });
    expect((fillShape(shape, { items: [] }).shipping as Record<string, unknown>).fulfillmentType).toBe(PLACEHOLDER); // what was sent before
    const body = fillShape(shape, { items: [], enums: enumChoices(schema) });
    expect(body.shipping).toMatchObject({ fulfillmentType: "PICKUP", state: "Karnataka", pincode: "560001" }); // other fields as before
    // the contract's own list wins over the schema
    expect(fillShape({ mode: { hint: "DELIVERY PICKUP" } }, { enums: enumChoices(schema) }).mode).toBe("DELIVERY");
    // emails, passwords and tokens are never replaced by an enum value
    expect(fillShape({ email: { hint: "" } }, { email: "a@b.co", enums: { email: ["X", "Y"] } }).email).toBe("a@b.co");
  });

  it("a site that refuses the tester's made-up value with Zod's enum message gets the body again with an allowed value", () => {
    const body = { items: [{ productId: "p1", qty: 2 }], shipping: { name: "A", fulfillmentType: PLACEHOLDER } };
    expect(placeholderPaths(body)).toEqual([["shipping", "fulfillmentType"]]);
    const msg = JSON.stringify({ error: ZOD(["PICKUP", "DELIVERY"], PLACEHOLDER) });
    expect(enumRetryBody(msg, body)).toEqual({ items: [{ productId: "p1", qty: 2 }], shipping: { name: "A", fulfillmentType: "PICKUP" } });
    expect(body.shipping.fulfillmentType).toBe(PLACEHOLDER); // the original is not changed
    // two made-up values: the path in Zod's issues (when the site returns them) says which one
    const two = { slot: PLACEHOLDER, mode: PLACEHOLDER };
    const issues = JSON.stringify({ error: ZOD(["COD", "UPI"], PLACEHOLDER), issues: [{ code: "invalid_enum_value", path: ["mode"], message: ZOD(["COD", "UPI"], PLACEHOLDER) }] });
    expect(enumRetryBody(issues, two)).toEqual({ slot: PLACEHOLDER, mode: "COD" });
    // Zod 4 wording
    expect(enumRetryBody(JSON.stringify({ error: 'Invalid option: expected one of "PICKUP"|"DELIVERY"' }), { t: PLACEHOLDER })).toEqual({ t: "PICKUP" });
  });

  it("never changes an attack's deliberate values, and never retries other errors", () => {
    // the site refuses role "ADMIN" (a value the tester chose on purpose): no retry
    expect(enumRetryBody(ZOD(["USER"], "ADMIN"), { role: "ADMIN", name: PLACEHOLDER })).toBeNull();
    // nothing made up in the body: no retry
    expect(enumRetryBody(ZOD(["PICKUP", "DELIVERY"], PLACEHOLDER), { price: 1, total: 1 })).toBeNull();
    // another validation error: no retry
    expect(enumRetryBody(JSON.stringify({ error: "Please check the form." }), { mode: PLACEHOLDER })).toBeNull();
    expect(enumRetryBody("", { mode: PLACEHOLDER })).toBeNull();
  });

  it("end to end with a fake site: a registration that needs a plan is retried with an allowed one and passes", async () => {
    const spec = "## 6. API Contract\n| Method | Path | Auth | Request | Response | Errors |\n|---|---|---|---|---|---|\n| POST | /api/auth/register | Public | { name: string, email: string, password: string, plan: string } | { user } | 400 |\n## 7. Pages\n";
    const sent: unknown[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      const u = new URL(url);
      const body = init.body ? JSON.parse(String(init.body)) : undefined;
      if (u.pathname === "/api/auth/register") {
        sent.push(body);
        if (!["BASIC", "PRO"].includes(body.plan)) return new Response(JSON.stringify({ error: ZOD(["BASIC", "PRO"], body.plan) }), { status: 400 });
        if (String(body.password).length < 8) return new Response(JSON.stringify({ error: "weak" }), { status: 400 });
        return new Response(JSON.stringify({ user: { id: body.email, email: body.email } }), { status: 201, headers: { "set-cookie": `sid=${body.email}; Path=/` } });
      }
      return new Response("", { status: 404 });
    }) as unknown as typeof fetch;
    const files = [
      { path: "SRS.md", content: spec },
      ...["/api/auth/register", "/api/auth/login"].map((p) => ({ path: `app${p}/route.ts`, content: "export async function POST() {}" })),
    ];
    const { journeys } = await runJourneys({ base: "http://x", files, fetchImpl });
    expect(journeys.find((j: { id: string }) => j.id === "register")).toMatchObject({ status: "pass" });
    expect(sent[0]).toMatchObject({ plan: PLACEHOLDER });
    expect(sent[1]).toMatchObject({ plan: "BASIC" });
    // the weak-password check still fails the weak password (the retry fixed only the plan, not the password)
    expect(journeys.find((j: { id: string }) => j.id === "register-weak")).toMatchObject({ status: "pass" });
  });
});

// The Sunrise Bakery draft (Dec 23 2026), run through every live check by hand on a real database: "place an order" and "the
// administrator can add a product" failed only because of the tester. With these two fixes: 39 / 39 journeys, 20 / 20 attacks.
describe("the tester reads the whole request body from the contract", () => {
  const SPEC = `## 6. API Contract
| method | path | auth required | request JSON | success JSON | error cases |
|---|---|---|---|---|---|
| POST | /api/orders | User | \`{"items": [{"productId": "string", "qty": 1}], "orderType": "PICKUP"|"DELIVERY", "recipientName": "string", "recipientPhone": "string", "addressLine": "string?", "pincode": "string?", "state": "string?", "deliveryTierId": "string?", "notes": "string?"}\` | \`{"order": {"id": "string"}}\` | 400, 401 |
| POST | /api/admin/products | Admin | \`{"name": "string", "price": 0, "isFeatured": false, "gstRate": 0, "imageUrl": "string?"}\` | \`{"product": {"id": "string"}}\` | 400 |
| PATCH | /api/admin/users/[id]/role | Admin | {"role": "USER"|"ADMIN"} | {"user": {"id": "string"}} | 400 |
## 7. Pages
`;

  it("a | inside a cell's JSON (\"PICKUP\"|\"DELIVERY\") does not end the body: every field is read, the first choice is sent", () => {
    const shape = contractShape(SPEC, "POST", "/api/orders");
    expect(Object.keys(shape!)).toEqual(["items", "orderType", "recipientName", "recipientPhone", "addressLine", "pincode", "state", "deliveryTierId", "notes"]);
    const body = fillShape(shape, { items: [{ productId: "p1", qty: 2 }] });
    expect(body).toMatchObject({ orderType: "PICKUP", recipientPhone: "9876543210", pincode: "560001", addressLine: "12 MG Road" });
    expect(fillShape(contractShape(SPEC, "PATCH", "/api/admin/users/[id]/role"), {})).toEqual({ role: "USER" });
  });

  it("joinSplitCells joins only cells split inside { [ or a `", () => {
    expect(joinSplitCells(["POST", " /api/x ", ' `{"a": "X"', '"Y", "b": 1}` ', " ok "])).toEqual(["POST", " /api/x ", ' `{"a": "X"|"Y", "b": 1}` ', " ok "]);
    expect(joinSplitCells(["a", "b", "c"])).toEqual(["a", "b", "c"]);
  });

  it("the contract's example values are used: false stays a boolean, 0 a number, null null", () => {
    const body = fillShape(contractShape(SPEC, "POST", "/api/admin/products"), { name: "Cake" });
    expect(body).toMatchObject({ name: "Cake", price: 0, isFeatured: false, gstRate: 0 });
    expect(fillShape({ active: { hint: "true" }, notes: { hint: "null" }, rating: { hint: "4.5" } }, {})).toEqual({ active: true, notes: null, rating: 4.5 });
    // a type word still works as before
    expect(fillShape({ n: { hint: "number" }, b: { hint: "boolean" } }, {})).toEqual({ n: 1, b: true });
  });
});
