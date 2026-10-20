import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { PortMemory } from "./supervisor.ts";

/** A missing, unreadable or corrupt file is no remembered port, and a failed write is
 * dropped: losing the port costs the web app its browser storage, never a start. */
export function portFile(file: string): PortMemory {
	return {
		recall() {
			try {
				const { port } = JSON.parse(readFileSync(file, "utf8"));
				return Number.isInteger(port) && port > 0 && port < 65_536
					? port
					: undefined;
			} catch {
				return undefined;
			}
		},
		remember(port) {
			try {
				mkdirSync(path.dirname(file), { recursive: true });
				writeFileSync(file, JSON.stringify({ port }));
			} catch {}
		},
	};
}
