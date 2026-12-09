import type { ExtendedFloat } from "@tz-ps-conductor/sdk/generated/model";
import {
	getNetworkOutputSeries,
	getNetworkSeries,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { own } from "@/lib/own";

export interface AttributeAddress {
	project: string;
	network: string;
	type: string;
	attribute: string;
	components: readonly string[];
	// The latest version when left out.
	version?: string;
	// Reads the output series a solve wrote, in place of the inputs.
	output?: boolean;
}

export interface AttributeSeries {
	version_id: string;
	timesteps: string[];
	// component -> values; only the components holding a series.
	series: Record<string, ExtendedFloat[]>;
}

// A set read is cut into parts, one request each for whole series. A part's names stay
// within READ_BUDGET characters of the query, under common proxy limits, and its values
// within PART_VALUES. The server's DuckDB memory grows with a read's values, and its
// default limit is 1 GiB: 2,000,000 values read within 192 MiB, 4.4 million failed at
// 256 MiB, and 17 million in one read ran out at 1 GiB.
const READ_BUDGET = 6000;
const PART_VALUES = 2_000_000;

// A spread into `push` puts every element on the stack, which a window overflows.
function append<T>(into: T[], from: readonly T[]) {
	for (const item of from) into.push(item);
}

// An item may name a series under several names, as at two versions; it costs its
// longest, so the parts fit each version's read.
export function seriesParts<T>(
	items: readonly T[],
	steps: number,
	names: (item: T) => readonly string[],
): T[][] {
	const parts: T[][] = [];
	let characters = 0;
	let values = 0;
	for (const item of items) {
		const cost = Math.max(
			...names(item).map(
				(name) =>
					new URLSearchParams({ component: name }).toString().length + 1,
			),
		);
		const part = parts.at(-1);
		if (
			part === undefined ||
			characters + cost > READ_BUDGET ||
			values + steps > PART_VALUES
		) {
			parts.push([item]);
			characters = cost;
			values = steps;
		} else {
			part.push(item);
			characters += cost;
			values += steps;
		}
	}
	return parts;
}

// One attribute's series across a type, every part at the first's version. `steps` is
// the length of the network's time axis. A part that holds one series longer than
// PART_VALUES is read in windows of PART_VALUES steps.
export async function readAttributeSeries(
	{
		project,
		network,
		type,
		attribute,
		components: named,
		version: asked,
		output = false,
	}: AttributeAddress,
	steps: number,
	signal?: AbortSignal,
): Promise<AttributeSeries> {
	const readSet = output ? getNetworkOutputSeries : getNetworkSeries;
	const read = async (
		names: readonly string[],
		version?: string,
		window?: { offset: number; limit: number },
	): Promise<AttributeSeries> => {
		const answer = await readSet(
			project,
			network,
			{
				type: [type],
				attribute: [attribute],
				component: [...names],
				...window,
				...(version === undefined ? {} : { version }),
			},
			{ signal },
		);
		return {
			version_id: answer.version_id,
			timesteps: answer.timesteps,
			series: { ...own(own(answer.series, type), attribute) },
		};
	};
	const readPart = async (
		names: readonly string[],
		version?: string,
	): Promise<AttributeSeries> => {
		const [only = ""] = names;
		if (names.length > 1 || steps <= PART_VALUES) {
			// Windowed to the axis the part was sized from: the latest version's axis can be
			// longer, and an unwindowed read would take all of it.
			return read(names, version, { offset: 0, limit: Math.max(steps, 1) });
		}
		const first = await read(names, version, { offset: 0, limit: PART_VALUES });
		const timesteps = [...first.timesteps];
		const values = [...(own(first.series, only) ?? [])];
		let last = first;
		while (last.timesteps.length === PART_VALUES) {
			last = await read(names, first.version_id, {
				offset: timesteps.length,
				limit: PART_VALUES,
			});
			append(timesteps, last.timesteps);
			append(values, own(last.series, only) ?? []);
		}
		return {
			version_id: first.version_id,
			timesteps,
			series: values.length > 0 ? { [only]: values } : {},
		};
	};
	const [firstPart = [], ...rest] = seriesParts(named, steps, (name) => [name]);
	const first = await readPart(firstPart, asked);
	// Joined by `fromEntries`: `Object.assign` sets the prototype for `__proto__`.
	const joined = Object.entries(first.series);
	for (const names of rest) {
		append(
			joined,
			Object.entries((await readPart(names, first.version_id)).series),
		);
	}
	return {
		version_id: first.version_id,
		timesteps: first.timesteps,
		series: Object.fromEntries(joined),
	};
}

/**
 * Whether a series longer than a part differs between two versions, read window by
 * window at both and released, so no more than one window of each is held, and no
 * further once one differs. `undefined` when the base read fails with an error
 * `unreadable` accepts. The first failure aborts the other read and is the one thrown.
 */
export async function seriesDiffers(
	{
		project,
		network,
		type,
		attribute,
	}: Omit<AttributeAddress, "components" | "version">,
	was: { version: string; component: string },
	now: { version: string; component: string },
	steps: number,
	unreadable: (error: unknown) => boolean,
	signal?: AbortSignal,
): Promise<boolean | undefined> {
	const stop = new AbortController();
	const abort = () => stop.abort(signal?.reason);
	signal?.addEventListener("abort", abort);
	if (signal?.aborted) abort();
	const window = async (
		side: { version: string; component: string },
		offset: number,
	) => {
		const answer = await getNetworkSeries(
			project,
			network,
			{
				type: [type],
				attribute: [attribute],
				component: [side.component],
				offset,
				limit: PART_VALUES,
				version: side.version,
			},
			{ signal: stop.signal },
		);
		return own(own(own(answer.series, type), attribute), side.component) ?? [];
	};
	try {
		for (let offset = 0; offset < steps; offset += PART_VALUES) {
			let failure: { error: unknown; base: boolean } | undefined;
			const settle = (read: Promise<ExtendedFloat[]>, base: boolean) =>
				read.catch((error: unknown) => {
					failure ??= { error, base };
					stop.abort();
					throw error;
				});
			const settled = await Promise.allSettled([
				settle(window(was, offset), true),
				settle(window(now, offset), false),
			]);
			if (failure !== undefined) {
				if (failure.base && unreadable(failure.error)) return undefined;
				throw failure.error;
			}
			const [before = [], after = []] = settled.map((each) =>
				each.status === "fulfilled" ? each.value : [],
			);
			if (
				before.length !== after.length ||
				before.some((value, at) => value !== after[at])
			) {
				return true;
			}
		}
		return false;
	} finally {
		signal?.removeEventListener("abort", abort);
	}
}

export const readsInWindows = (steps: number) => steps > PART_VALUES;
