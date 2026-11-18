import { readFileSync } from "node:fs";

const { peerDependencies = {}, peerDependenciesMeta = {} } = JSON.parse(
	readFileSync("package.json", "utf8"),
);
const entry = "'@tz-ps-conductor/sdk@file:../frontend-sdk':";
const key = (name) => (name.startsWith("@") ? `'${name}'` : name);

const expected = [];
if (Object.keys(peerDependencies).length > 0) {
	expected.push("    peerDependencies:");
	for (const [name, range] of Object.entries(peerDependencies)) {
		expected.push(`      ${key(name)}: ${range}`);
	}
}
if (Object.keys(peerDependenciesMeta).length > 0) {
	expected.push("    peerDependenciesMeta:");
	for (const [name, meta] of Object.entries(peerDependenciesMeta)) {
		expected.push(`      ${key(name)}:`);
		for (const [field, value] of Object.entries(meta)) {
			expected.push(`        ${field}: ${value}`);
		}
	}
}

let stale = false;
for (const app of ["frontend", "frontend-next"]) {
	const path = `../${app}/pnpm-lock.yaml`;
	const lines = readFileSync(path, "utf8").split("\n");
	const start = lines.indexOf(`  ${entry}`);
	if (start === -1) {
		console.error(`${path} has no entry for ${entry}`);
		stale = true;
		continue;
	}
	let end = start + 1;
	while (end < lines.length && lines[end] !== "") end++;
	const block = lines.slice(start + 1, end);
	const first = block.findIndex((line) =>
		line.startsWith("    peerDependencies"),
	);
	const peers = first === -1 ? [] : block.slice(first);
	if (peers.join("\n") !== expected.join("\n")) {
		console.error(`${path} records different peers for ${entry}`);
		console.error(`expected:\n${expected.join("\n")}`);
		console.error(`found:\n${peers.join("\n")}`);
		stale = true;
	}
}

process.exit(stale ? 1 : 0);
