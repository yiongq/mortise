const forbidden = require("./config/core-forbidden-deps.json");
const layers = require("./config/workspace-layers.json");

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const packages = forbidden.packages.map((name) => name.split("*").map(escapeRegex).join("[^/]+"));
const builtins = [...forbidden.builtins, "node:net", "node:tls", "node:dgram", "node:module"].map(
  (name) => escapeRegex(name.replace(/^node:/, "")),
);
// Specs 07, 10 and 11: model SDKs are wired in only by the root eval scripts, never in these
// packages (e-commerce, enterprise, eval).
const modelSdks = ["@anthropic-ai/sdk", "openai"].map(escapeRegex);
const workspaceTarget = "^(?:packages/|@mortise/)|(?:^|/)node_modules/@mortise/";
const packageTarget = (directory) => {
  const name = escapeRegex(directory.slice("packages/".length));
  return `^(?:packages/|@mortise/)${name}(?:/|$)|(?:^|/)node_modules/@mortise/${name}(?:/|$)`;
};
// Expand the same policy per source layer, so each row has its own allowlist.
const layerRules = Object.entries(layers).map(([directory, allowed]) => ({
  name: "layer-allowed-deps",
  severity: "error",
  from: { path: `^${directory.split("*").map(escapeRegex).join("[^/]+")}/` },
  to: {
    path: workspaceTarget,
    // Internal references are legal; adapters and clients have no package access.
    pathNot:
      [...(directory.startsWith("packages/") ? [directory] : []), ...allowed]
        .map(packageTarget)
        .join("|") || "(?!)",
  },
}));

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: "adapters-only-network",
      severity: "error",
      from: { path: "^(?:adapters|clients)/" },
      to: { path: workspaceTarget },
    },
    ...layerRules,
    {
      name: "layer-allowed-deps",
      severity: "error",
      from: { path: "^packages/" },
      to: {
        dependencyTypes: ["local", "localmodule"],
        pathNot: "^packages/|(?:^|/)node_modules/",
      },
    },
    {
      name: "no-undeclared-deps",
      severity: "error",
      from: {},
      to: { dependencyTypes: ["npm-no-pkg", "npm-unknown"] },
    },
    {
      // Runtime sources ship without devDependencies (an n8n node must load with only its
      // dependencies), so src files may not import them; test files under src may.
      name: "no-dev-deps-in-src",
      severity: "error",
      from: { path: "^(?:packages|adapters)/[^/]+/src/", pathNot: "\\.(?:test|spec)\\.ts$" },
      to: { dependencyTypes: ["npm-dev"] },
    },
    {
      name: "core-no-frameworks",
      severity: "error",
      from: { path: "^packages/core/" },
      to: {
        path: `(?:^|/)node_modules/(?:${packages.join("|")})(?:/|$)|^(?:${packages.join("|")})(?:/|$)|^(?:node:)?(?:${builtins.join("|")})(?:/|$)`,
      },
    },
    {
      name: "no-model-sdk",
      severity: "error",
      from: { path: "^packages/(?:domain-ecommerce|domain-enterprise|eval)/" },
      to: {
        path: `(?:^|/)node_modules/(?:${modelSdks.join("|")})(?:/|$)|^(?:${modelSdks.join("|")})(?:/|$)`,
      },
    },
  ],
  options: {
    // Use its isolated TS 6 parser, including inline import() type references.
    parser: "tsc",
    // Retain incoming edges to fixtures so packages cannot import them either.
    doNotFollow: { path: "(?:^|/)node_modules/|^tests/fixtures/" },
    // Check workspace real paths and imports erased during TS compilation too.
    preserveSymlinks: false,
    tsPreCompilationDeps: true,
    // Each workspace package must declare its own dependencies, not inherit root's.
    combinedDependencies: false,
    enhancedResolveOptions: { conditionNames: ["types", "import", "require", "node", "default"] },
  },
};
