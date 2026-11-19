import { readFileSync } from "node:fs";

const {
	dependencies = {},
	peerDependencies = {},
	peerDependenciesMeta = {},
} = JSON.parse(readFileSync("package.json", "utf8"));
const entry = "'@tz-ps-conductor/sdk@file:../frontend-sdk':";
const snapshot = "  '@tz-ps-conductor/sdk@file:../frontend-sdk";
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

const blockAt = (lines, start) => {
	let end = start + 1;
	while (end < lines.length && lines[end] !== "") end++;
	return lines.slice(start + 1, end);
};

// A snapshot lists the peers it resolved among its dependencies, so only the names in
// `dependencies` are compared. They are pinned exactly, so the recorded version is the
// pin, followed by its own peers in brackets when it has any.
const recordedDependencies = (block) => {
	const recorded = new Map();
	const first = block.indexOf("    dependencies:");
	if (first === -1) return recorded;
	for (const line of block.slice(first + 1)) {
		const match = /^ {6}'?([^':]+)'?: (.+)$/.exec(line);
		if (match === null) break;
		const [, name, version] = match;
		recorded.set(name, version.replace(/\(.*$/, ""));
	}
	return recorded;
};

let stale = false;
for (const [name, version] of Object.entries(dependencies)) {
	if (!/^\d+\.\d+\.\d+$/.test(version)) {
		console.error(`pin ${name} exactly in package.json, not ${version}`);
		stale = true;
	}
}
if (stale) process.exit(1);
for (const app of ["frontend", "frontend-next"]) {
	const path = `../${app}/pnpm-lock.yaml`;
	const lines = readFileSync(path, "utf8").split("\n");
	const start = lines.indexOf(`  ${entry}`);
	if (start === -1) {
		console.error(`${path} has no entry for ${entry}`);
		stale = true;
		continue;
	}
	const block = blockAt(lines, start);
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

	const snapshots = lines.indexOf("snapshots:");
	const resolutions = lines
		.map((line, index) => ({ line, index }))
		.filter(
			({ line, index }) => index > snapshots && line.startsWith(snapshot),
		);
	if (resolutions.length === 0) {
		console.error(`${path} has no snapshot for ${entry}`);
		stale = true;
	}
	for (const { index } of resolutions) {
		const recorded = recordedDependencies(blockAt(lines, index));
		for (const [name, version] of Object.entries(dependencies)) {
			if (recorded.get(name) !== version) {
				console.error(
					`${path} records ${name}@${recorded.get(name) ?? "nothing"} for ${entry}, not ${version}; run \`make -C frontend-sdk refresh\` and commit ${app}/pnpm-lock.yaml`,
				);
				stale = true;
			}
		}
		for (const name of recorded.keys()) {
			if (!(name in dependencies) && !(name in peerDependencies)) {
				console.error(
					`${path} records ${name} for ${entry}, which package.json no longer lists; run \`make -C frontend-sdk refresh\` and commit ${app}/pnpm-lock.yaml`,
				);
				stale = true;
			}
		}
	}
}

process.exit(stale ? 1 : 0);
