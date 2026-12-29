import { applyVariantIdentity } from "./app/VariantIdentity.ts";

applyVariantIdentity(__dirname);
require("./compileCache.cjs");
require("./main.cjs");
