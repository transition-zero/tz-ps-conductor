import { HttpResponse, http } from "msw";
import { expect, test } from "vitest";
import { server } from "#/test/server";
import {
	type AttributeAddress,
	attributeSeriesQueryOptions,
	PART_VALUES,
	readAttributeSeries,
} from "./series-read";

const SET = "*/projects/:project/networks/:name/series";

const ADDRESS: AttributeAddress = {
	project: "Iberia 2035",
	network: "iberia-base",
	type: "generators",
	attribute: "p_max_pu",
	components: ["wind"],
};

interface Read {
	component: string[];
	offset: string | null;
	limit: string | null;
	version: string | null;
}

function captureReads(
	answer: (read: Read) => { steps: number; version: string },
) {
	const reads: Read[] = [];
	server.use(
		http.get(SET, ({ request }) => {
			const query = new URL(request.url).searchParams;
			const read = {
				component: query.getAll("component"),
				offset: query.get("offset"),
				limit: query.get("limit"),
				version: query.get("version"),
			};
			reads.push(read);
			const { steps, version } = answer(read);
			return HttpResponse.json({
				version_id: version,
				timesteps: new Array<string>(steps).fill("t"),
				series: {
					generators: {
						p_max_pu: Object.fromEntries(
							read.component.map((name) => [
								name,
								new Array<number>(steps).fill(0),
							]),
						),
					},
				},
			});
		}),
	);
	return reads;
}

test("a series longer than one part is read in windows of a part, the later at the first's version", async () => {
	// Arrange
	const reads = captureReads(({ offset }) =>
		offset === "0"
			? { steps: PART_VALUES, version: "v-7" }
			: { steps: 1, version: "v-8" },
	);

	// Act
	const read = await readAttributeSeries(ADDRESS, { steps: PART_VALUES + 1 });

	// Assert
	expect(reads).toEqual([
		{
			component: ["wind"],
			offset: "0",
			limit: String(PART_VALUES),
			version: null,
		},
		{
			component: ["wind"],
			offset: String(PART_VALUES),
			limit: String(PART_VALUES),
			version: "v-7",
		},
	]);
	expect(read.version_id).toBe("v-7");
	expect(read.timesteps).toHaveLength(PART_VALUES + 1);
	expect(read.series.wind).toHaveLength(PART_VALUES + 1);
});

test("a read that names no component is refused without a request", async () => {
	// Arrange
	const reads = captureReads(() => ({ steps: 3, version: "v-7" }));

	// Act
	const read = readAttributeSeries(
		{ ...ADDRESS, components: [] },
		{ steps: 3 },
	);

	// Assert
	await expect(read).rejects.toThrow("names no component");
	expect(reads).toEqual([]);
});

test("a count of components is not taken as the size of a read", () => {
	// @ts-expect-error The size names its steps, so a count passed in its place fails.
	attributeSeriesQueryOptions(ADDRESS, ADDRESS.components.length);
});
