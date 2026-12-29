// oxlint-disable effecttsgo/node-builtin-import -- Runs before main.cjs reads the environment, before any Effect runtime.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

export const VARIANT_PACKAGE_NAME = "t3code-variant";

/**
 * Settings that keep a variant build apart from an installed T3 Code: its own home, browser
 * profile and taskbar identity. An inherited `T3CODE_HOME` is ignored, because a terminal inside
 * the official app sets it to that app's data.
 */
export function variantEnvironment(input: {
  readonly packageName: unknown;
  readonly homeDirectory: string;
  readonly appDataDirectory: string;
  readonly variantHome: string | undefined;
}): Record<string, string> {
  if (input.packageName !== VARIANT_PACKAGE_NAME) return {};
  return {
    T3CODE_HOME: input.variantHome?.trim() || NodePath.join(input.homeDirectory, ".t3-variant"),
    T3CODE_DESKTOP_USER_DATA_DIR: NodePath.join(input.appDataDirectory, VARIANT_PACKAGE_NAME),
    T3CODE_DESKTOP_APP_USER_MODEL_ID: "com.sudomedic.t3code-variant",
    T3CODE_DESKTOP_VARIANT_NAME: "T3 Code Variant",
  };
}

/** `bundleDirectory` is `apps/desktop/dist-electron`, three levels below the app's package.json. */
export function applyVariantIdentity(bundleDirectory: string) {
  let packageName: unknown;
  try {
    const manifest = NodePath.join(bundleDirectory, "../../../package.json");
    packageName = JSON.parse(NodeFS.readFileSync(manifest, "utf8")).name;
  } catch {
    return;
  }
  const homeDirectory = NodeOS.homedir();
  Object.assign(
    process.env,
    variantEnvironment({
      packageName,
      homeDirectory,
      appDataDirectory:
        process.env.APPDATA?.trim() || NodePath.join(homeDirectory, "AppData", "Roaming"),
      variantHome: process.env.T3CODE_VARIANT_HOME,
    }),
  );
}
