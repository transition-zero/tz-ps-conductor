import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

/** A `gh` in `directory` that records that it ran and exits 1. */
export function installFailingGh(directory: string): {
	readonly directory: string;
	ran(): boolean;
} {
	mkdirSync(directory, { recursive: true });
	const marker = path.join(directory, "gh-ran");
	const quoted = `'${marker.replaceAll("'", "'\\''")}'`;
	writeFileSync(
		path.join(directory, "gh"),
		`#!/bin/sh\ntouch ${quoted}\necho 'gh must not run in an update check' >&2\nexit 1\n`,
		{ mode: 0o755 },
	);
	return { directory, ran: () => existsSync(marker) };
}
