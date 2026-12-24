import { expect, test } from "@factory/testing/test";
import { parse as parseYaml } from "yaml";
import { readFileSync } from "node:fs";

type EnvVar = { key?: string; sync?: boolean; value?: string };
type Blueprint = { services: { name: string; envVars?: EnvVar[] }[]; envVarGroups?: { envVars: EnvVar[] }[] };

const blueprint = parseYaml(readFileSync(new URL("../render.yaml", import.meta.url), "utf8")) as Blueprint;
const envExample = readFileSync(new URL("../.env.example", import.meta.url), "utf8");
const serviceVars = blueprint.services.flatMap((service) => (service.envVars ?? []).map((envVar) => ({ service: service.name, ...envVar })));
const allVars = [...serviceVars, ...(blueprint.envVarGroups ?? []).flatMap((group) => group.envVars)];

test("a deployer types each prompted value once", () => {
  const prompted = serviceVars.filter((envVar) => envVar.sync === false).map((envVar) => envVar.key);
  expect(prompted.length).toBeGreaterThan(0);
  expect(prompted).toEqual([...new Set(prompted)]);
});

test("the Blueprint asks for no URL and points at no one else's repo", () => {
  const keys = allVars.map((envVar) => envVar.key);
  expect(keys).not.toContain("FACTORY_PUBLIC_URL");
  expect(allVars.filter((envVar) => envVar.key === "FACTORY_DEMO_REPO" && envVar.value !== undefined)).toEqual([]);
});

test("every key the Blueprint sets is documented in .env.example", () => {
  const renderBuildOnly = new Set(["NODE_VERSION"]);
  const undocumented = allVars.flatMap((envVar) => (envVar.key && !renderBuildOnly.has(envVar.key) && !new RegExp(`^${envVar.key}=`, "m").test(envExample) ? [envVar.key] : []));
  expect(undocumented).toEqual([]);
});
