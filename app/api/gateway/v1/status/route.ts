import { authorizeGatewayRead } from "@/lib/gateway-read";

export const dynamic = "force-dynamic";

// The site (or its owner) can check what is left of the trial. Does not use up any quota.
export async function GET(req: Request) {
  return authorizeGatewayRead(req);
}
