import type { World } from "./world";

export interface Env {
  WORLD: DurableObjectNamespace<World>;
  ASSETS: Fetcher;
  /** "production" from wrangler.jsonc; "dev" only from .dev.vars. */
  ENV: string;
  /** Secret: signs cookies. */
  SECRET: string;
}
