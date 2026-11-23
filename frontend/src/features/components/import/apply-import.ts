import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model/componentBody";
import {
	type Attributes,
	type Draft,
	type DraftEntry,
	type EntryKey,
	entryId,
	sameValue,
	type UpdateEntry,
} from "../draft/draft";
import type { PlannedRow } from "./plan-import";

function withoutNulls(values: Attributes, into: Attributes = {}): Attributes {
	const body = { ...into };
	for (const [field, value] of Object.entries(values)) {
		if (value === null) {
			delete body[field];
		} else {
			body[field] = value;
		}
	}
	return body;
}

function merged(
	entry: UpdateEntry | undefined,
	key: EntryKey,
	values: Attributes,
	saved: ComponentBody | undefined,
): UpdateEntry | undefined {
	const patch = { ...entry?.patch };
	const before = { ...entry?.before };
	for (const [field, value] of Object.entries(values)) {
		const was = field in before ? before[field] : (saved?.[field] ?? null);
		if (sameValue(value, was)) {
			delete patch[field];
			delete before[field];
		} else {
			patch[field] = value;
			before[field] = was;
		}
	}
	return Object.keys(patch).length === 0
		? undefined
		: { op: "update", ...key, patch, before };
}

/**
 * The plan's new and changed rows written into the draft in one pass, since the
 * draft's own edits look each entry up linearly.
 */
export function applyImport(
	draft: Draft,
	type: string,
	rows: readonly PlannedRow[],
): Draft {
	const entries: (DraftEntry | undefined)[] = [...draft.entries];
	const index = new Map(draft.entries.map((entry, at) => [entryId(entry), at]));
	const put = (id: string, entry: DraftEntry | undefined) => {
		const at = index.get(id);
		if (at !== undefined) {
			entries[at] = entry;
		} else if (entry !== undefined) {
			index.set(id, entries.push(entry) - 1);
		}
	};
	for (const row of rows) {
		if (row.state === "new") {
			const key = { type, name: row.name };
			put(entryId(key), {
				op: "create",
				...key,
				body: withoutNulls(row.values),
			});
		} else if (row.state === "changed" && row.target !== undefined) {
			const key = { type, name: row.target.key };
			const id = entryId(key);
			const at = index.get(id);
			const entry = at === undefined ? undefined : entries[at];
			put(
				id,
				entry?.op === "create"
					? { ...entry, body: withoutNulls(row.values, entry.body) }
					: merged(
							entry?.op === "update" ? entry : undefined,
							key,
							row.values,
							row.target.saved,
						),
			);
		}
	}
	return {
		...draft,
		entries: entries.filter((entry) => entry !== undefined),
	};
}
