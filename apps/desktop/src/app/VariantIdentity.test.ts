// oxlint-disable effecttsgo/node-builtin-import -- Tests a module that runs before any Effect runtime.
import * as NodePath from "node:path";
import { assert, it } from "@effect/vitest";

import { VARIANT_PACKAGE_NAME, variantEnvironment } from "./VariantIdentity.ts";

const input = { homeDirectory: "/home/me", appDataDirectory: "/appdata", variantHome: undefined };

it("keeps a variant build out of the official app's data", () => {
  const env = variantEnvironment({ ...input, packageName: VARIANT_PACKAGE_NAME });
  assert.equal(env.T3CODE_HOME, NodePath.join("/home/me", ".t3-variant"));
  assert.equal(env.T3CODE_DESKTOP_USER_DATA_DIR, NodePath.join("/appdata", "t3code-variant"));
});

it("changes nothing in an official build", () => {
  assert.deepEqual(variantEnvironment({ ...input, packageName: "t3code" }), {});
});
