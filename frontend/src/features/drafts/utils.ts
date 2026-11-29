import type { I18n } from "@lingui/core";
import { plural, t } from "@lingui/core/macro";
import type { QueryClient } from "@tanstack/react-query";
import type {
	ExtendedFloat,
	Error as Problem,
	SeriesPatch,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	componentRowsQueryOptions,
	componentTypeQueryOptions,
	gridFields,
} from "@/features/components/utils";
import { CUSTOM_CONSTRAINTS } from "@/features/constraints/constants";
import {
	currentName,
	type Draft,
	type DraftEntry,
	deletedBy,
	type EntryKey,
	findEntry,
} from "@/features/drafts/draft";
import {
	componentPart,
	type DraftRecord,
	seriesPart,
} from "@/features/drafts/record";
import {
	byComponent,
	type ChangedSeries,
	changedSeries,
	editedSeries,
	extendedFloat,
	fallbackOf,
	readValue,
	type SeriesAddress,
	type SeriesCells,
	type SeriesDraft,
	seriesAt,
} from "@/features/drafts/series-draft";
import { readAttributeSeries } from "@/features/drafts/series-read";
import {
	networkOverviewQueryOptions,
	typeLabel,
	typeSingularLabel,
} from "@/features/networks/utils";
import { shownNumber } from "@/lib/format-number";
import { own } from "@/lib/own";

export function changeCount(record: DraftRecord | undefined): number {
	return (
		(record?.entries.length ?? 0) +
		(record?.constraints?.length ?? 0) +
		changedSeries(seriesPart(record)).length
	);
}

// From 1,000 the short form reads "5.2k changes"; the full form holds the count.
export function changesWords(
	i18n: I18n,
	count: number,
): { full: string; short: string } {
	const full = t`${plural(count, { one: "# change", other: "# changes" })}`;
	const compact = i18n.number(count, { notation: "compact" });
	return {
		full,
		short:
			count >= 1000
				? t`${plural(count, { one: `${compact} change`, other: `${compact} changes` })}`
				: full,
	};
}

// `Generator` -> `generator`, `StorageUnit` -> `storage unit`.
export const singular = (componentType: string) =>
	componentType.replace(/(?<=[a-z])(?=[A-Z])/g, " ").toLowerCase();

function counted(
	typeNames: ReadonlyMap<string, string>,
	type: string,
	count: number,
) {
	const componentType = typeNames.get(type);
	const one = (
		typeSingularLabel(type) ??
		(componentType === undefined ? typeLabel(type) : singular(componentType))
	).toLowerCase();
	const other = typeLabel(type).toLowerCase();
	return plural(count, { one: `# ${one}`, other: `# ${other}` });
}

function seriesTitle(
	i18n: I18n,
	series: SeriesDraft | undefined,
	typeNames: ReadonlyMap<string, string>,
): string {
	const changed = changedSeries(series);
	const [first] = changed;
	if (first === undefined) return "";
	if (
		changed.every(
			(each) => each.type === first.type && each.attribute === first.attribute,
		)
	) {
		const parts = counted(typeNames, first.type, changed.length);
		return t`edit ${first.attribute} for ${parts}`;
	}
	const count = i18n.number(changed.length);
	return t`edit ${count} series`;
}

// `typeNames` maps each url token to its `component_type`.
export function suggestTitle(
	i18n: I18n,
	draft: Draft | undefined,
	series: SeriesDraft | undefined,
	typeNames: ReadonlyMap<string, string>,
): string {
	const verbs: Record<DraftEntry["op"], (parts: string) => string> = {
		create: (parts) => t`add ${parts}`,
		update: (parts) => t`edit ${parts}`,
		delete: (parts) => t`delete ${parts}`,
	};
	const clauses = (["create", "update", "delete"] as const).flatMap((op) => {
		const counts = new Map<string, number>();
		for (const entry of draft?.entries ?? []) {
			if (entry.op === op) {
				counts.set(entry.type, (counts.get(entry.type) ?? 0) + 1);
			}
		}
		if (counts.size === 0) return [];
		const parts = [...counts].map(([type, count]) =>
			counted(typeNames, type, count),
		);
		return [verbs[op](parts.join(", "))];
	});
	const edited = seriesTitle(i18n, series, typeNames);
	const title = [...clauses, ...(edited === "" ? [] : [edited])].join("; ");
	return title.charAt(0).toUpperCase() + title.slice(1);
}

export interface BatchRefusal {
	entry: EntryKey;
	// The name shown for the entry where its key is not one, as a constraint's row id.
	shownName?: string;
	field: string | undefined;
	message: string;
	// The draft part that sent the cell; undefined for one the save did not send, which
	// the server can refuse too, such as a reference to a missing component.
	part: "components" | "series" | undefined;
	// The value the batch sent for an updated field, which the refusal was for.
	sentValue?: unknown;
	sentOp?: "create" | "update" | "delete";
	// For a series part: the cells and whole series the draft held when it was sent.
	sentCells?: SeriesCells;
	sentValues?: Float64Array;
}

export function sentCell(
	draft: Draft,
	key: EntryKey,
	field: string | undefined,
): boolean {
	const entry = findEntry(draft, key);
	return (
		entry !== undefined &&
		(entry.op !== "update" ||
			field === undefined ||
			field === "name" ||
			Object.hasOwn(entry.patch, field))
	);
}

export interface MappedBatchProblem {
	refusals: BatchRefusal[];
	title?: string;
	form?: string[];
}

const OPERATION = /^operations\[(\d+)\](?:\.([^.]+))?/;
// The JSON batch and the multipart batch alike.
const CONSTRAINT = /^(?:body\.)?(?:batch\.)?constraints\.(\d+)(?:\.([^.]+))?$/;
// The JSON batch and the multipart batch, whose batch part nests the operations.
const BODY_OPERATION =
	/^body\.(?:batch\.)?operations\.(\d+)(?:\.body\.([^.]+))?/;
// As the JSON batch, the multipart batch and the series route each name the title.
const TITLE = new Set(["body.title", "body.batch.title", "query.title"]);

// A location by type and name uses the type's singular name and the component's name
// after the batch, which may itself hold dots: `Bus.ES3.north.carrier`.
function byTypeAndName(
	location: string,
	draft: Draft,
	tokens: ReadonlyMap<string, string>,
): Pick<BatchRefusal, "entry" | "field"> | undefined {
	const first = location.indexOf(".");
	const last = location.lastIndexOf(".");
	const type = tokens.get(location.slice(0, first));
	if (first === -1 || last <= first || type === undefined) return undefined;
	const name = location.slice(first + 1, last);
	const entry = draft.entries.find(
		(candidate) => candidate.type === type && currentName(candidate) === name,
	);
	return {
		entry: { type, name: entry?.name ?? name },
		field: location.slice(last + 1),
	};
}

// `sources[n]` is the entry operation n came from, as `toBatch` returns them; `tokens`
// maps each `component_type` to its url token. `series` is the series sent, keyed by
// the draft's keys. `constraints[n]` is the grid's row id of the constraint sent at n,
// and its name.
export function mapBatchProblem(
	problem: Partial<Problem>,
	sources: readonly EntryKey[],
	draft: Draft,
	tokens: ReadonlyMap<string, string>,
	series?: SeriesPatch,
	seriesDraft?: SeriesDraft,
	constraints: readonly { key: string; name: string }[] = [],
): MappedBatchProblem {
	const mapped: MappedBatchProblem = { refusals: [] };
	const detail = problem.detail ?? "";
	const errors = problem.errors?.length
		? problem.errors
		: [{ location: detail, message: detail }];
	for (const { location, message } of errors) {
		if (TITLE.has(location)) {
			mapped.title ??= message;
			continue;
		}
		const constraint = CONSTRAINT.exec(location);
		const constrained =
			constraint === null ? undefined : constraints[Number(constraint[1])];
		if (constraint !== null && constrained !== undefined) {
			mapped.refusals.push({
				entry: { type: CUSTOM_CONSTRAINTS, name: constrained.key },
				shownName: constrained.name,
				field: constraint[2],
				message,
				part: undefined,
			});
			continue;
		}
		const match = OPERATION.exec(location) ?? BODY_OPERATION.exec(location);
		const entry = match === null ? undefined : sources[Number(match[1])];
		const found =
			match === null
				? byTypeAndName(location, draft, tokens)
				: entry && { entry, field: match[2] };
		if (found === undefined) {
			if (message !== "")
				mapped.form = [...new Set([...(mapped.form ?? []), message])];
			continue;
		}
		// A series is located only by type and name, never by operation.
		const bySeries =
			match === null &&
			found.field !== undefined &&
			seriesAt(series, {
				type: found.entry.type,
				attribute: found.field,
				component: found.entry.name,
			}) !== undefined;
		const sentEntry = findEntry(draft, found.entry);
		const at = {
			type: found.entry.type,
			attribute: found.field ?? "",
			component: found.entry.name,
		};
		const sentCells = bySeries ? seriesAt(seriesDraft?.changes, at) : undefined;
		const sentValues = bySeries ? seriesAt(seriesDraft?.values, at) : undefined;
		mapped.refusals.push({
			...found,
			message,
			part: bySeries
				? "series"
				: sentCell(draft, found.entry, found.field)
					? "components"
					: undefined,
			...(sentCells === undefined ? {} : { sentCells }),
			...(sentValues === undefined ? {} : { sentValues }),
			...(!bySeries && sentEntry !== undefined ? { sentOp: sentEntry.op } : {}),
			...(!bySeries &&
			sentEntry?.op === "update" &&
			found.field !== undefined &&
			Object.hasOwn(sentEntry.patch, found.field)
				? { sentValue: sentEntry.patch[found.field] }
				: {}),
		});
	}
	return mapped;
}

export type DraftPatch =
	| { patch: SeriesPatch }
	| { problems: string[] }
	| { stale: true };

/** Save sends no series of a component the draft deletes, itself or by a cascade. */
export const seriesKept = (
	components: Draft | undefined,
	type: string,
	component: string,
) =>
	components === undefined ||
	deletedBy(components, { type, name: component }) === undefined;

/** The draft's series cells that are not numbers, which keep Save off; Save skips a deleted component's. */
export const invalidCells = (record: DraftRecord | undefined): number =>
	changedSeries(seriesPart(record))
		.filter(({ type, component }) =>
			seriesKept(componentPart(record), type, component),
		)
		.reduce(
			(count, { cells }) =>
				count +
				Object.values(cells).filter((text) => readValue(text) === undefined)
					.length,
			0,
		);

const cellProblem = (
	component: string,
	attribute: string,
	typed: string | undefined,
	at: string,
) =>
	typed
		? t`${component} ${attribute}: "${typed}" is not a number at ${at}.`
		: t`${component} ${attribute} has no value at ${at}.`;

/** Each series' first cell that is not a number, in the words a save refusing it uses. */
export function invalidCellProblems(
	record: DraftRecord | undefined,
	timesteps: readonly string[],
): { key: string; message: string }[] {
	return changedSeries(seriesPart(record)).flatMap(
		({ type, attribute, component, cells }) => {
			if (!seriesKept(componentPart(record), type, component)) return [];
			const first = Object.keys(cells)
				.map(Number)
				.sort((a, b) => a - b)
				.find((index) => readValue(cells[String(index)] ?? "") === undefined);
			if (first === undefined) return [];
			return [
				{
					key: JSON.stringify([type, attribute, component]),
					message: cellProblem(
						component,
						attribute,
						cells[String(first)]?.trim(),
						timesteps[first] ?? String(first + 1),
					),
				},
			];
		},
	);
}

// Keyed by the draft's keys, as the draft is; only the edited components are read.
// Each edited series in full, since a series write replaces a series whole: the values
// held at the draft's base, or the component's fallback where it holds none, with the
// draft's cells over them. A component the draft creates holds nothing yet, and takes
// its fallback from the create; one it deletes is left out. A series the edits leave
// as held is not sent, and one it removes is sent as `null`. The held values are read
// afresh: a cached copy can predate the base, and the If-Match would not catch it.
export async function draftPatch(
	queryClient: QueryClient,
	{
		project,
		name,
		framework,
	}: { project: string; name: string; framework: string },
	draft: SeriesDraft,
	components: Draft | undefined,
): Promise<DraftPatch> {
	const sent: [SeriesAddress, ExtendedFloat[] | null][] = [];
	const problems: string[] = [];
	const grouped = new Map<string, Map<string, ChangedSeries[]>>();
	for (const each of changedSeries(draft)) {
		const attributes = grouped.get(each.type) ?? new Map();
		grouped.set(each.type, attributes);
		const edited = attributes.get(each.attribute) ?? [];
		attributes.set(each.attribute, edited);
		edited.push(each);
	}
	for (const [type, attributes] of grouped) {
		// The rows and the time axis at the base the series were drafted on, which a
		// version's read never changes; the latest's cache can hold another version.
		const [description, rows, network] = await Promise.all([
			queryClient.ensureQueryData(componentTypeQueryOptions(framework, type)),
			queryClient.ensureQueryData(
				componentRowsQueryOptions(project, name, type, draft.baseVersion),
			),
			queryClient.ensureQueryData(
				networkOverviewQueryOptions(project, name, draft.baseVersion),
			),
		]);
		const timesteps = network.timesteps ?? [];
		const byName = new Map(rows.items.map((row) => [row.name, row]));
		const created = new Map(
			(components?.entries ?? []).flatMap((entry) =>
				entry.op === "create" && entry.type === type
					? [[entry.name, entry.body] as const]
					: [],
			),
		);
		const kept = (component: string) => seriesKept(components, type, component);
		const fields = gridFields(
			description,
			[
				...rows.items,
				...[...created].map(([component, body]) => ({
					...body,
					component_type: type,
					name: component,
				})),
			],
			Object.fromEntries([...attributes.keys()].map((each) => [each, {}])),
		);
		for (const [attribute, edited] of attributes) {
			const field = fields.find((item) => item.name === attribute);
			const saved = edited
				.filter((each) => !each.removed)
				.map((each) => each.component)
				.filter((component) => !created.has(component) && kept(component));
			const held =
				saved.length === 0
					? undefined
					: await readAttributeSeries(
							{ project, network: name, type, attribute, components: saved },
							timesteps.length,
						);
			if (held !== undefined && held.version_id !== draft.baseVersion) {
				return { stale: true };
			}
			for (const { component, cells, values: whole, removed } of edited) {
				if (!kept(component)) continue;
				const body = created.get(component) ?? byName.get(component);
				if (body === undefined) {
					problems.push(t`${component} is no longer in ${name}.`);
					continue;
				}
				if (removed) {
					if (!created.has(component))
						sent.push([{ type, attribute, component }, null]);
					continue;
				}
				const before = own(held?.series, component);
				const values = editedSeries(
					whole === undefined ? before : Array.from(whole, extendedFloat),
					held?.timesteps.length ?? timesteps.length,
					field && fallbackOf(field, body[attribute]),
					cells,
				);
				const first = values.indexOf(undefined);
				if (first !== -1) {
					const at = (held?.timesteps ?? timesteps)[first] ?? String(first + 1);
					problems.push(
						cellProblem(component, attribute, cells[String(first)]?.trim(), at),
					);
				} else if (
					!(
						before !== undefined &&
						before.length === values.length &&
						before.every((value, index) => value === values[index])
					)
				) {
					sent.push([
						{ type, attribute, component },
						values as ExtendedFloat[],
					]);
				}
			}
		}
	}
	return problems.length > 0 ? { problems } : { patch: byComponent(sent) };
}

export function shownValue(i18n: I18n, value: unknown): string {
	if (typeof value === "number") return shownNumber(i18n, value);
	if (typeof value === "boolean") return value ? t`True` : t`False`;
	if (typeof value === "object" && value !== null) {
		const points = Object.keys(value).length;
		return plural(points, {
			one: "Curve · # point",
			other: "Curve · # points",
		});
	}
	return String(value);
}

// A value a draft's change shows beside another, where no value and empty text both
// read "empty".
export function shownOrEmpty(i18n: I18n, value: unknown): string {
	return value === null || value === undefined || value === ""
		? t`empty`
		: shownValue(i18n, value);
}
