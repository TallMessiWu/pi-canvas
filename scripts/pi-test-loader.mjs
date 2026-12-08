import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

function findPiNodeModules() {
	const agentDir = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
	const versionFile = join(agentDir, "install", "current-version");
	if (existsSync(versionFile)) {
		const version = readFileSync(versionFile, "utf8").trim();
		const candidate = join(agentDir, "install", "releases", version, "node_modules");
		if (existsSync(candidate)) return candidate;
	}
	return undefined;
}

const piNodeModules = findPiNodeModules();

if (piNodeModules) {
	registerHooks({
		resolve(specifier, context, nextResolve) {
			if (
				specifier === "@earendil-works/pi-tui" ||
				specifier === "@earendil-works/pi-coding-agent" ||
				specifier === "lovely-mermaid"
			) {
				const pkgDir = join(piNodeModules, specifier);
				const pkgJson = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));
				const mainRel =
					typeof pkgJson.exports === "string"
						? pkgJson.exports
						: pkgJson.exports?.["."]?.import ?? pkgJson.exports?.["."]?.default ?? pkgJson.main;
				if (mainRel) {
					return {
						url: pathToFileURL(join(pkgDir, mainRel)).href,
						shortCircuit: true,
					};
				}
			}
			return nextResolve(specifier, context);
		},
	});
}
