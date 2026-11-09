import { readFileSync } from "node:fs";

const { peerDependencies } = JSON.parse(readFileSync("package.json", "utf8"));
const header = "'@tz-ps-composer/sdk@file:../frontend-sdk':";
let stale = false;

for (const app of ["frontend", "frontend-next"]) {
	const lock = readFileSync(`../${app}/pnpm-lock.yaml`, "utf8");
	const start = lock.indexOf(`\n  ${header}\n`);
	const block = lock.slice(start, lock.indexOf("\n\n", start + 1));
	for (const [name, range] of Object.entries(peerDependencies)) {
		const key = name.startsWith("@") ? `'${name}'` : name;
		if (!block.includes(`\n      ${key}: ${range}\n`)) {
			console.error(`${app}/pnpm-lock.yaml does not record peer ${name}@${range}`);
			stale = true;
		}
	}
}

process.exit(stale ? 1 : 0);
