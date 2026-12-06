export const LEGACY_RUNTIME_BUNDLE_FILES = ['crossnode-persistent-session.mjs', 'crossnode-mcp.mjs', 'crossnode-claude-fork.mjs'] as const;
export const CONTROL_SERVICE_BUNDLE_FILE = 'crossnode-control-service.mjs' as const;
export const PRE_METADATA_RUNTIME_BUNDLE_FILES = [...LEGACY_RUNTIME_BUNDLE_FILES, CONTROL_SERVICE_BUNDLE_FILE] as const;
export const RUNTIME_BUNDLE_FILES = [...PRE_METADATA_RUNTIME_BUNDLE_FILES, 'crossnode-claude-metadata.mjs'] as const;

export const REPAIR_BUNDLE_SUFFIX_PATTERN = '-repair-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}';
export const BUNDLE_DIRECTORY_NAME_REGEX = new RegExp(`^[a-f0-9]{64}(?:${REPAIR_BUNDLE_SUFFIX_PATTERN})?$`);
export const REPAIR_BUNDLE_SUFFIX_REGEX = new RegExp(`^${REPAIR_BUNDLE_SUFFIX_PATTERN}$`);

/** Parse a content-addressed runtime-bundles child basename into its 64-hex
 * bundle version and repair flag. Returns null for any non-canonical name. */
export function parseBundleDirectoryName(name: string): { version: string; repaired: boolean } | null {
  if (!BUNDLE_DIRECTORY_NAME_REGEX.test(name)) return null;
  return { version: name.slice(0, 64), repaired: name.length > 64 };
}

/** Shared CNS component directory rule across deployment, control verification,
 * installation manifest publication, schema validation, and rediscovery. */
export function isValidCnsBundleDirectory(root: string, bundleDirectory: string, version: string): boolean {
  if (!/^[a-f0-9]{64}$/.test(version)) return false;
  if (bundleDirectory === root) return true;
  const standard = root + '/runtime-bundles/' + version;
  if (bundleDirectory === standard) return true;
  return bundleDirectory.startsWith(standard) && REPAIR_BUNDLE_SUFFIX_REGEX.test(bundleDirectory.slice(standard.length));
}
