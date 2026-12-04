import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

// electron-builder's own asar and YAML readers, so the check adds no dependency.
const desktop = createRequire(import.meta.url);
const builder = createRequire(
	createRequire(desktop.resolve("electron-builder")).resolve("app-builder-lib"),
);
const asar = builder("@electron/asar") as {
	extractFile(archive: string, file: string): Buffer;
};
const yaml = builder("js-yaml") as { load(text: string): unknown };

const [release, channel, sign] = process.argv.slice(2);
if (release === undefined || channel === undefined || sign === undefined) {
	console.error("usage: check-mac-update.ts <release dir> <channel> <sign>");
	process.exit(2);
}

function fail(message: string): never {
	console.error(`::error::${message}`);
	process.exit(1);
}

const metadataFile = path.join(release, `${channel}-mac.yml`);
let metadata: { version?: unknown; files?: { url?: unknown }[] };
try {
	metadata = yaml.load(readFileSync(metadataFile, "utf8")) as typeof metadata;
} catch (error) {
	fail(`${metadataFile} could not be read: ${String(error)}`);
}
if (typeof metadata?.version !== "string") {
	fail(`${metadataFile} names no version.`);
}
const zip = `tz-ps-conductor-${metadata.version}-mac-arm64.zip`;
for (const file of [zip, `${zip}.blockmap`]) {
	if (!existsSync(path.join(release, file))) {
		fail(`electron-builder wrote no ${path.join(release, file)}.`);
	}
}
// MacUpdater picks the zip from `files`, and reads `path` only when `files` is empty.
if (!(metadata.files ?? []).some((file) => file.url === zip)) {
	fail(`${metadataFile} lists no ${zip} in its files.`);
}

const archive = path.join(
	release,
	"mac-arm64",
	"Conductor.app",
	"Contents",
	"Resources",
	"app.asar",
);
let signed: unknown;
try {
	({ signed } = JSON.parse(
		asar.extractFile(archive, "package.json").toString("utf8"),
	) as { signed?: unknown });
} catch (error) {
	fail(`${archive} holds no readable package.json: ${String(error)}`);
}
if ((signed === true) !== (sign === "true")) {
	fail(
		`${archive} has signed: ${JSON.stringify(signed)}, but the build's sign is ${sign}.`,
	);
}
