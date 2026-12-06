import { test } from "node:test";
import assert from "node:assert/strict";
import { catalogProfileSchema } from "../packages/agent-host/src/model-catalog.ts";
import { agentModelsSchema } from "../packages/coordinator/src/agent-models.ts";
import { modelCatalogLookupProfile } from "../packages/workbench/src/lib-model-catalog-profile.ts";
import { modelCatalogKey } from "../packages/workbench/src/lib-model-catalog-cache.ts";

test("conversation model requests omit attachment and future display metadata before strict schema validation", () => {
  const profile = {
    ...catalogProfileSchema.parse({
      id: "codex-local",
      name: "Codex",
      provider: "codex",
      node_id: "local",
      executable: "C:/fixture/codex.exe",
      native_config: { kind: "codex", home: "C:/fixture/home" },
      model: "selected-model",
      reasoning_effort: "high",
    }),
    revision: 3,
    created_at: "2026-10-30T00:00:00.000Z",
    updated_at: "2026-10-30T00:00:00.000Z",
    archived_at: null,
    attachment_limits: { max_files: 10 },
    attachment_capabilities: { images: true },
    future_metadata: { display: "additional field" },
  };
  const key = modelCatalogKey(modelCatalogLookupProfile(profile));
  const request = { profile: JSON.parse(key), refresh: true };
  assert.doesNotThrow(() => agentModelsSchema.parse(request));
  assert.deepEqual(Object.keys(request.profile).sort(), [
    "environment_keys", "executable", "executable_args", "native_config",
    "node_id", "provider", "web_search",
  ]);
  assert.equal(
    modelCatalogKey(modelCatalogLookupProfile({
      ...profile, name: "Renamed", model: "another-model", reasoning_effort: "low",
      attachment_limits: { max_files: 100 }, future_metadata: { display: "changed" },
    })),
    key,
  );
  assert.notEqual(
    modelCatalogKey(modelCatalogLookupProfile({ ...profile, executable: "C:/fixture/new-codex.exe" })),
    key,
  );
});

test("model request projection preserves native provider and execution configuration", () => {
  const profile = catalogProfileSchema.parse({
    provider: "dsh", node_id: "server", executable: "/bin/node",
    executable_args: ["/opt/dsh/cli.mjs"], environment_keys: ["PROVIDER_API_KEY"],
    native_config: { kind: "dsh", home: "/home/fixture/.dsh", profile: "web", provider: "fixture" },
    dsh: { home: "/home/fixture/.dsh", profile: "crossnode", provider: "fixture", patches: [] },
    model: "selected", model_provider: "fixture", reasoning_effort: "high",
  });
  const lookup = modelCatalogLookupProfile(profile);
  const parsed = agentModelsSchema.parse({ profile: lookup }).profile;
  assert.deepEqual(parsed.native_config, profile.native_config);
  assert.deepEqual(parsed.dsh, profile.dsh);
  assert.deepEqual(parsed.executable_args, profile.executable_args);
  assert.deepEqual(parsed.environment_keys, profile.environment_keys);
  assert.equal(parsed.node_id, "server");
  assert.equal(parsed.model, undefined);
  assert.equal(parsed.model_provider, undefined);
  assert.equal(parsed.reasoning_effort, undefined);
  const claude = modelCatalogLookupProfile({
    provider: "claude", node_id: "local", executable: "/bin/claude", max_turns: 6,
    web_search: "live", native_config: { kind: "claude", config_dir: "/home/fixture/.claude" },
  });
  assert.equal(agentModelsSchema.parse({ profile: claude }).profile.max_turns, 6);
  assert.equal(claude.web_search, "live");
});
