import { parseArguments, printHelp } from "./cli";
import { runCheckData } from "./run";

try {
  const result = parseArguments(process.argv.slice(2));
  if (result.type === "help") {
    printHelp();
  } else {
    runCheckData(result.options);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
