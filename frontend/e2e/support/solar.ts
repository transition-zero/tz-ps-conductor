import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

// model.energy (Tom Brown and contributors) publishes no licence for this series. It
// is ERA5 converted by atlite, and the Copernicus licence lets ERA5 be redistributed
// with this attribution: contains modified Copernicus Climate Change Service
// information 2011. Neither ECMWF nor the European Commission is responsible for any
// use of it.
const SOURCE =
	"https://model.energy/data/time-series-f17c3736a2719ce7da58484180d89e2d.csv";
const SHA256 =
	"f41bcace470e1cd06fe96934b81c4026b3e72bd60c4ba4ab6169c2e9af4c8644";
// Gitignored; the CI job keeps it with actions/cache under the same path.
export const SOLAR_CACHE = resolve(import.meta.dirname, "../.cache");

const sha256 = (bytes: Uint8Array) =>
	createHash("sha256").update(bytes).digest("hex");

export type SevilleSolar = { path: string } | { problem: string };

/** The hourly 2011 Seville capacity factors PyPSA's Quickstart 3 reads, from the cache or downloaded into it. */
export async function sevilleSolar(): Promise<SevilleSolar> {
	const path = join(SOLAR_CACHE, `seville-2011-${SHA256.slice(0, 12)}.csv`);
	const cached = await readFile(path).catch(() => undefined);
	if (cached !== undefined && sha256(cached) === SHA256) {
		return { path };
	}
	let bytes: Uint8Array;
	try {
		const response = await fetch(SOURCE);
		if (!response.ok) {
			return { problem: `${SOURCE} answered ${response.status}.` };
		}
		bytes = new Uint8Array(await response.arrayBuffer());
	} catch (error) {
		return { problem: `${SOURCE} could not be reached: ${String(error)}.` };
	}
	if (sha256(bytes) !== SHA256) {
		return {
			problem: `${SOURCE} no longer has SHA-256 ${SHA256}; the published series changed.`,
		};
	}
	await mkdir(SOLAR_CACHE, { recursive: true });
	await writeFile(path, bytes);
	return { path };
}
