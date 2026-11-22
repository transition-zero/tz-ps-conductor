import type { I18n } from "@lingui/core";
import { plural, t } from "@lingui/core/macro";
import type { Error as Problem } from "@tz-ps-conductor/sdk/generated/model";
import {
	currentName,
	type Draft,
	type DraftEntry,
	type EntryKey,
	findEntry,
} from "@/features/drafts/draft";
import { type DraftRecord, seriesPart } from "@/features/drafts/record";
import { changedSeries } from "@/features/drafts/series-draft";
import { typeLabel, typeSingularLabel } from "@/features/networks/utils";
import { shownNumber } from "@/lib/format-number";

export function changeCount(record: DraftRecord | undefined): number {
	return (
		(record?.entries.length ?? 0) + changedSeries(seriesPart(record)).length
	);
}

// `Generator` -> `generator`, `StorageUnit` -> `storage unit`.
const singular = (componentType: string) =>
	componentType.replace(/(?<=[a-z])(?=[A-Z])/g, " ").toLowerCase();

// `typeNames` maps each url token to its `component_type`.
export function suggestTitle(
	draft: Draft,
	typeNames: ReadonlyMap<string, string>,
): string {
	const verbs: Record<DraftEntry["op"], (parts: string) => string> = {
		create: (parts) => t`add ${parts}`,
		update: (parts) => t`edit ${parts}`,
		delete: (parts) => t`delete ${parts}`,
	};
	const clauses = (["create", "update", "delete"] as const).flatMap((op) => {
		const counts = new Map<string, number>();
		for (const entry of draft.entries) {
			if (entry.op === op) {
				counts.set(entry.type, (counts.get(entry.type) ?? 0) + 1);
			}
		}
		if (counts.size === 0) return [];
		const parts = [...counts].map(([type, count]) => {
			const componentType = typeNames.get(type);
			const one = (
				typeSingularLabel(type) ??
				(componentType === undefined
					? typeLabel(type)
					: singular(componentType))
			).toLowerCase();
			const other = typeLabel(type).toLowerCase();
			return plural(count, { one: `# ${one}`, other: `# ${other}` });
		});
		return [verbs[op](parts.join(", "))];
	});
	const title = clauses.join("; ");
	return title.charAt(0).toUpperCase() + title.slice(1);
}

export interface BatchRefusal {
	entry: EntryKey;
	field: string | undefined;
	message: string;
	// Whether the batch sent the cell. The server can refuse one it did not, such as a
	// reference to a missing component.
	sent: boolean;
	// The value the batch sent for an updated field, which the refusal was for.
	sentValue?: unknown;
	sentOp?: "create" | "update" | "delete";
}

function sentCell(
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
			field in entry.patch)
	);
}

export interface MappedBatchProblem {
	refusals: BatchRefusal[];
	title?: string;
	form?: string[];
}

const OPERATION = /^operations\[(\d+)\](?:\.([^.]+))?/;
const BODY_OPERATION = /^body\.operations\.(\d+)/;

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
// maps each `component_type` to its url token.
export function mapBatchProblem(
	problem: Partial<Problem>,
	sources: readonly EntryKey[],
	draft: Draft,
	tokens: ReadonlyMap<string, string>,
): MappedBatchProblem {
	const mapped: MappedBatchProblem = { refusals: [] };
	const detail = problem.detail ?? "";
	const errors = problem.errors?.length
		? problem.errors
		: [{ location: detail, message: detail }];
	for (const { location, message } of errors) {
		if (location === "body.title") {
			mapped.title ??= message;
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
		const sent = findEntry(draft, found.entry);
		mapped.refusals.push({
			...found,
			message,
			sent: sentCell(draft, found.entry, found.field),
			...(sent === undefined ? {} : { sentOp: sent.op }),
			...(sent?.op === "update" &&
			found.field !== undefined &&
			found.field in sent.patch
				? { sentValue: sent.patch[found.field] }
				: {}),
		});
	}
	return mapped;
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
