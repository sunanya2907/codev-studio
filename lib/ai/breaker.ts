// Circuit breaker per provider. When a provider fails again and again (down, rate-limited, wrong key) the router stops
// sending it requests for a while instead of making every build wait for the same failure. A rejected key is never
// going to fix itself, so it is skipped for much longer.
import { PROVIDER_HEALTH_KINDS, type ProviderErrorKind, type ProviderId } from "@/lib/ai/types";

export class CircuitBreaker {
  private state = new Map<ProviderId, { fails: number; openUntil: number }>();

  constructor(
    private now: () => number = Date.now,
    private threshold = 3,
    private openMs = 60_000,
    private authOpenMs = 10 * 60_000
  ) {}

  /** false while the provider is "open" (skipped). After the pause one request is let through to test it. */
  allow(p: ProviderId): boolean {
    const s = this.state.get(p);
    return !s || s.openUntil <= this.now();
  }

  success(p: ProviderId): void {
    this.state.delete(p);
  }

  failure(p: ProviderId, kind: ProviderErrorKind): void {
    if (!PROVIDER_HEALTH_KINDS.has(kind)) return; // a wrong model name or a blocked prompt says nothing about the provider
    const s = this.state.get(p) ?? { fails: 0, openUntil: 0 };
    s.fails += 1;
    if (kind === "auth") s.openUntil = this.now() + this.authOpenMs;
    else if (s.fails >= this.threshold) s.openUntil = this.now() + this.openMs;
    this.state.set(p, s);
  }

  /** For the admin health page. */
  snapshot(): { provider: ProviderId; fails: number; openForMs: number }[] {
    return [...this.state.entries()].map(([provider, s]) => ({ provider, fails: s.fails, openForMs: Math.max(0, s.openUntil - this.now()) }));
  }
}
