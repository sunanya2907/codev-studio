// The one-click hosts besides Vercel (lib/deploy/hosts/*). Adding a host: write its adapter (types.ts) and list it here.
import type { Fetch } from "@/lib/deploy/http";
import { digitalOceanHost } from "@/lib/deploy/hosts/digitalocean";
import { herokuHost } from "@/lib/deploy/hosts/heroku";
import { railwayHost } from "@/lib/deploy/hosts/railway";
import { renderHost } from "@/lib/deploy/hosts/render";
import type { HostAdapter, HostId } from "@/lib/deploy/hosts/types";

export const HOST_IDS: readonly HostId[] = ["render", "railway", "heroku", "digitalocean"];
export const isHostId = (x: unknown): x is HostId => typeof x === "string" && (HOST_IDS as readonly string[]).includes(x);

export function hostAdapter(id: HostId, token: string, fetchFn: Fetch = fetch): HostAdapter {
  switch (id) {
    case "render":
      return renderHost(token, fetchFn);
    case "railway":
      return railwayHost(token, fetchFn);
    case "heroku":
      return herokuHost(token, fetchFn);
    case "digitalocean":
      return digitalOceanHost(token, fetchFn);
  }
}
