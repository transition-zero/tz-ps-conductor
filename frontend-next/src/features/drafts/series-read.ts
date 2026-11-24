import type { ExtendedFloat } from "@tz-ps-conductor/sdk/generated/model";
import { getNetworkSeries } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { own } from "@/lib/own";

export interface AttributeAddress {
	project: string;
	network: string;
	type: string;
	attribute: string;
	components: readonly string[];
}

export interface AttributeSeries {
	version_id: string;
	timesteps: string[];
	series: Record<string, ExtendedFloat[]>;
}

const READ_BUDGET = 6000;
const PART_VALUES = 2_000_000;

function append<T>(into: T[], from: readonly T[]) {
	for (const item of from) into.push(item);
}

function seriesParts(names: readonly string[], steps: number): string[][] {
	const parts: string[][] = [];
	let characters = 0;
	let values = 0;
	for (const name of names) {
		const cost = new URLSearchParams({ component: name }).toString().length + 1;
		const part = parts.at(-1);
		if (
			part === undefined ||
			characters + cost > READ_BUDGET ||
			values + steps > PART_VALUES
		) {
			parts.push([name]);
			characters = cost;
			values = steps;
		} else {
			part.push(name);
			characters += cost;
			values += steps;
		}
	}
	return parts;
}

export async function readAttributeSeries(
	{ project, network, type, attribute, components: named }: AttributeAddress,
	steps: number,
): Promise<AttributeSeries> {
	const read = async (
		names: readonly string[],
		version?: string,
		window?: { offset: number; limit: number },
	): Promise<AttributeSeries> => {
		const answer = await getNetworkSeries(project, network, {
			type: [type],
			attribute: [attribute],
			component: [...names],
			...window,
			...(version === undefined ? {} : { version }),
		});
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
	const [firstPart = [], ...rest] = seriesParts(named, steps);
	const first = await readPart(firstPart);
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
