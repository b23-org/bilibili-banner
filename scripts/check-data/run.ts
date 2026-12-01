import {
  resolveWorkspacePaths,
  type WorkspacePathOverrides,
} from "../shared/paths";
import { auditManifestDirectories, auditPhysicalAssets } from "./audit";
import { processEmptyDirectories } from "./clean";
import { printClean, printStep, printSummary } from "./reporter";
import { validateManifests } from "./schema";
import type { CheckDataOptions } from "./types";

export function runCheckData(
  options: CheckDataOptions,
  pathOverrides?: string | WorkspacePathOverrides,
): boolean {
  const paths = resolveWorkspacePaths(pathOverrides);
  console.log("# check-data");

  const schema = validateManifests(paths);
  printStep(schema.result);

  if (options.manifestOnly) {
    printSummary([schema.result]);
    const ok = schema.result.issues.length === 0;
    process.exitCode = ok ? 0 : 1;
    return ok;
  }

  if (!schema.context) {
    printSummary([schema.result]);
    process.exitCode = 1;
    return false;
  }

  const cleanResult = processEmptyDirectories(paths, options.clean);
  printClean(cleanResult);

  const assets = auditPhysicalAssets(schema.context, paths);
  printStep(assets);

  const directories = auditManifestDirectories(schema.context, paths);
  printStep(directories);

  const results = [schema.result, assets, directories];
  printSummary(results, cleanResult);
  const ok =
    results.every((result) => result.issues.length === 0) &&
    cleanResult.errors.length === 0;
  process.exitCode = ok ? 0 : 1;
  return ok;
}
