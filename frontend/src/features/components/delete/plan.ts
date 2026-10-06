import type { QueryClient } from "@tanstack/react-query";
import { getGetComponentReferrersQueryOptions } from "#/sdk/generated/components/components";
import type { ComponentReferrer } from "#/sdk/generated/model/componentReferrer";
import type { ComponentReferrers } from "#/sdk/generated/model/componentReferrers";
import {
	currentName,
	type Draft,
	deleteComponent,
	deletedBy,
	type EntryKey,
	findEntry,
	type IncomingField,
} from "../draft/draft";

export interface DeleteReading {
	key: EntryKey;
	referrers: ComponentReferrers;
}

export interface PlannedDelete {
	key: EntryKey;
	cascade: boolean;
	referrers: EntryKey[];
}

// `attributes` are those that bind a direct referrer to a target; an indirect one has
// none. `edited` marks a component whose draft edits the delete drops.
export interface PlannedRow extends EntryKey {
	target: boolean;
	attributes: string[];
	edited: boolean;
}

export interface DeletePlan {
	deletes: PlannedDelete[];
	// Draft creates among the targets, which only leave the draft.
	created: EntryKey[];
	rows: PlannedRow[];
	advisory: ComponentReferrer[];
}

const id = ({ type, name }: EntryKey) => `${type}/${name}`;

const same = (a: EntryKey, b: EntryKey) => id(a) === id(b);

function movedOff(
	draft: Draft,
	referrer: ComponentReferrer,
	target: EntryKey,
): boolean {
	const entry = findEntry(draft, referrer);
	if (entry?.op !== "update" || !(referrer.attribute in entry.patch)) {
		return false;
	}
	const renamed = findEntry(draft, target);
	const names = [target.name, renamed && currentName(renamed)];
	return !names.includes(entry.patch[referrer.attribute] as string);
}

interface Closure {
	key: EntryKey;
	required: ComponentReferrer[];
	cascade: EntryKey[];
	advisory: ComponentReferrer[];
}

// The read is of the saved version, so a referrer the draft already deletes or has
// pointed elsewhere is left out. A component the cascade reaches only through others
// is kept while any direct referrer is.
function closureOf(draft: Draft, { key, referrers }: DeleteReading): Closure {
	const kept = (referrer: ComponentReferrer) =>
		deletedBy(draft, referrer) === undefined && !movedOff(draft, referrer, key);
	const required = referrers.required.filter(kept);
	const direct = (component: EntryKey) =>
		referrers.required.some((referrer) => same(referrer, component));
	const cascade =
		required.length === 0
			? []
			: referrers.cascade
					.filter(
						(component) =>
							deletedBy(draft, component) === undefined &&
							(!direct(component) ||
								required.some((referrer) => same(referrer, component))),
					)
					.map(({ type, name }) => ({ type, name }));
	return {
		key,
		required,
		cascade,
		advisory: referrers.advisory.filter(kept),
	};
}

// A target inside another target's closure joins the draft only through that one's
// cascade, so the batch never names a component an earlier cascade took.
export function planDeletes(
	draft: Draft,
	readings: readonly DeleteReading[],
	created: readonly EntryKey[] = [],
): DeletePlan {
	const kept: Closure[] = [];
	for (const closure of readings.map((reading) => closureOf(draft, reading))) {
		if (
			kept.some((other) =>
				other.cascade.some((component) => same(component, closure.key)),
			)
		) {
			continue;
		}
		const absorbed = (other: Closure) =>
			closure.cascade.some((component) => same(component, other.key));
		kept.splice(0, kept.length, ...kept.filter((other) => !absorbed(other)));
		kept.push(closure);
	}

	const rows: PlannedRow[] = [];
	const add = (key: EntryKey, target: boolean, attributes: string[]) => {
		const row = rows.find((existing) => same(existing, key));
		if (row !== undefined) {
			row.attributes.push(
				...attributes.filter((value) => !row.attributes.includes(value)),
			);
			return;
		}
		rows.push({
			type: key.type,
			name: key.name,
			target,
			attributes,
			edited: findEntry(draft, key)?.op === "update",
		});
	};
	for (const key of created) {
		add(key, true, []);
	}
	for (const closure of kept) {
		add(closure.key, true, []);
		for (const component of closure.cascade) {
			add(
				component,
				false,
				closure.required
					.filter((referrer) => same(referrer, component))
					.map((referrer) => referrer.attribute),
			);
		}
	}

	const advisory = kept
		.flatMap((closure) => closure.advisory)
		.filter(
			(referrer, index, all) =>
				!rows.some((row) => same(row, referrer)) &&
				all.findIndex(
					(other) =>
						same(other, referrer) && other.attribute === referrer.attribute,
				) === index,
		);

	return {
		deletes: kept.map((closure) => ({
			key: closure.key,
			cascade: closure.cascade.length > 0,
			referrers: closure.cascade,
		})),
		created: [...created],
		rows,
		advisory,
	};
}

export async function readDeletePlan(
	queryClient: QueryClient,
	{
		project,
		network,
		version,
	}: { project: string; network: string; version: string | undefined },
	draft: Draft,
	saved: readonly EntryKey[],
	created: readonly EntryKey[],
): Promise<DeletePlan> {
	const readings = await Promise.all(
		saved.map(async (key) => ({
			key,
			referrers: await queryClient.fetchQuery(
				getGetComponentReferrersQueryOptions(project, network, {
					type: key.type,
					name: key.name,
					...(version === undefined ? {} : { version }),
				}),
			),
		})),
	);
	return planDeletes(draft, readings, created);
}

export function isCascade(plan: DeletePlan): boolean {
	return plan.deletes.some((planned) => planned.cascade);
}

export function applyDeletePlan(
	draft: Draft,
	plan: DeletePlan,
	incoming: readonly IncomingField[],
): Draft {
	let next = draft;
	for (const key of plan.created) {
		next = deleteComponent(
			next,
			key,
			{ cascade: false, referrers: [] },
			incoming,
		);
	}
	for (const { key, cascade, referrers } of plan.deletes) {
		next = deleteComponent(next, key, { cascade, referrers }, incoming);
	}
	return next;
}
