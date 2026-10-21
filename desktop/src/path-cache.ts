import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export interface PathCache {
	recall(): string | undefined;
	remember(loginPath: string): void;
}

/** A missing, unreadable or corrupt file, or one written by another version, is no
 * cached PATH, and a failed write is dropped: the cost is one more login shell. */
export function pathCache(file: string, version: string): PathCache {
	return {
		recall() {
			try {
				const cached = JSON.parse(readFileSync(file, "utf8"));
				return cached.version === version &&
					typeof cached.path === "string" &&
					cached.path !== ""
					? cached.path
					: undefined;
			} catch {
				return undefined;
			}
		},
		remember(loginPath) {
			try {
				mkdirSync(path.dirname(file), { recursive: true });
				writeFileSync(file, JSON.stringify({ version, path: loginPath }));
			} catch {}
		},
	};
}
