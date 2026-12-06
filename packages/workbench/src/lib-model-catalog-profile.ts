import type { Params } from "./lib-api.ts";

type CatalogProfile = Params<"agent_profiles.models">["profile"];

/** Send only runtime inputs; conversation profiles also contain display and attachment metadata. */
export function modelCatalogLookupProfile<T extends CatalogProfile>(profile: T): CatalogProfile {
  const {
    node_id,
    provider,
    executable,
    executable_args,
    web_search,
    max_turns,
    environment_keys,
    native_config,
    dsh,
  } = profile;
  return {
    node_id,
    provider,
    executable,
    executable_args,
    web_search,
    max_turns,
    environment_keys,
    native_config,
    dsh,
  };
}
