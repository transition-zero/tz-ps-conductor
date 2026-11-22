import type {
	ComponentReferrer,
	ComponentReferrers,
	ComponentTypeDescription,
	FieldReference,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	type Attributes,
	currentName,
	type Draft,
	deleteComponent,
	deletedBy,
	type EntryKey,
	findEntry,
	sameKey,
} from "@/features/drafts/draft";

export interface DeleteReading {
	key: EntryKey;
	referrers: ComponentReferrers;
}

// `shown` is the name the draft gives it. `attributes` bind a direct referrer to a
// target; one the cascade reaches through another has none. `edited` marks a component
// whose draft edits the delete drops; `unsaved` one the draft creates.
export interface PlannedRow extends EntryKey {
	shown: string;
	target: boolean;
	attributes: string[];
	edited: boolean;
	unsaved: boolean;
}

export interface DeletePlan {
	deletes: { key: EntryKey; cascade: boolean; referrers: EntryKey[] }[];
	// Creates the plan removes, targets or referrers, which only leave the draft.
	created: EntryKey[];
	rows: PlannedRow[];
	advisory: ComponentReferrer[];
}

// The descriptions of the types the draft writes, by url token, and each token's
// component type. A draft entry of a type `descriptions` lacks is not looked at.
export interface DraftReferences {
	descriptions: ReadonlyMap<string, ComponentTypeDescription>;
	componentTypeOf: (type: string) => string;
}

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
		referrers.required.some((referrer) => sameKey(referrer, component));
	const cascade =
		required.length === 0
			? []
			: referrers.cascade
					.filter(
						(component) =>
							deletedBy(draft, component) === undefined &&
							(!direct(component) ||
								required.some((referrer) => sameKey(referrer, component))),
					)
					.map(({ type, name }) => ({ type, name }));
	return {
		key,
		required,
		cascade,
		advisory: referrers.advisory.filter(kept),
	};
}

function referenceOf(
	description: ComponentTypeDescription,
	attribute: string,
): FieldReference | null {
	const field = description.fields.find((each) => each.name === attribute);
	if (field !== undefined) return field.references;
	return (
		description.port_families.find((family) =>
			new RegExp(family.pattern).test(attribute),
		)?.references ?? null
	);
}

const typeKey = (name: unknown) =>
	typeof name === "string" ? name.trim().toLowerCase() : undefined;

// The attributes of `values` that name one of `names` as a component of `typeName`, and
// whether each requires it. A typed reference whose type field `values` lacks is left
// to the server's read.
function naming(
	description: ComponentTypeDescription,
	values: Attributes,
	typeName: string,
	names: readonly string[],
): { attribute: string; required: boolean }[] {
	return Object.entries(values).flatMap(([attribute, value]) => {
		if (typeof value !== "string" || !names.includes(value)) return [];
		const reference = referenceOf(description, attribute);
		if (reference?.kind !== "component") return [];
		const namesType =
			reference.type_from_field === null
				? reference.component_types.some(
						(type) => typeKey(type) === typeKey(typeName),
					)
				: typeKey(values[reference.type_from_field]) === typeKey(typeName);
		return namesType
			? [{ attribute, required: reference.strength === "required" }]
			: [];
	});
}

// The server's cascade would take a create that requires a target, but the referrers
// read cannot see it, so the plan finds it and removes the create instead. Any other
// reference in a draft entry to a target is left naming nothing.
function draftReferrers(
	draft: Draft,
	targets: readonly EntryKey[],
	reached: readonly EntryKey[],
	{ descriptions, componentTypeOf }: DraftReferences,
): {
	required: { key: EntryKey; attributes: string[] }[];
	advisory: ComponentReferrer[];
} {
	const names = (key: EntryKey) => {
		const entry = findEntry(draft, key);
		return entry === undefined ? [key.name] : [key.name, currentName(entry)];
	};
	const valuesOf = (entry: Draft["entries"][number]) =>
		entry.op === "create"
			? entry.body
			: entry.op === "update"
				? entry.patch
				: undefined;
	const referencesTo = (entry: Draft["entries"][number], key: EntryKey) => {
		const description = descriptions.get(entry.type);
		const values = valuesOf(entry);
		return description === undefined || values === undefined
			? []
			: naming(description, values, componentTypeOf(key.type), names(key));
	};
	const closure = [...reached];
	const required: { key: EntryKey; attributes: string[] }[] = [];
	for (let grew = true; grew; ) {
		grew = false;
		for (const entry of draft.entries) {
			if (
				entry.op !== "create" ||
				closure.some((key) => sameKey(key, entry)) ||
				!closure.some((key) =>
					referencesTo(entry, key).some((each) => each.required),
				)
			) {
				continue;
			}
			const key = { type: entry.type, name: entry.name };
			closure.push(key);
			required.push({
				key,
				attributes: targets.flatMap((target) =>
					referencesTo(entry, target)
						.filter((each) => each.required)
						.map((each) => each.attribute),
				),
			});
			grew = true;
		}
	}
	const advisory = draft.entries.flatMap((entry) =>
		closure.some((key) => sameKey(key, entry)) ||
		deletedBy(draft, entry) !== undefined
			? []
			: targets.flatMap((target) =>
					referencesTo(entry, target)
						.filter((each) => !each.required)
						.map(({ attribute }) => ({
							type: entry.type,
							name: entry.name,
							attribute,
						})),
				),
	);
	return { required, advisory };
}

// A target inside another target's closure joins the draft only through that one's
// cascade, so the batch never names a component an earlier cascade took.
export function planDeletes(
	draft: Draft,
	readings: readonly DeleteReading[],
	created: readonly EntryKey[],
	references: DraftReferences,
): DeletePlan {
	const kept: Closure[] = [];
	for (const closure of readings.map((reading) => closureOf(draft, reading))) {
		if (
			kept.some((other) =>
				other.cascade.some((component) => sameKey(component, closure.key)),
			)
		) {
			continue;
		}
		const absorbed = (other: Closure) =>
			closure.cascade.some((component) => sameKey(component, other.key));
		kept.splice(0, kept.length, ...kept.filter((other) => !absorbed(other)));
		kept.push(closure);
	}

	const rows: PlannedRow[] = [];
	const add = (key: EntryKey, target: boolean, attributes: string[]) => {
		const row = rows.find((existing) => sameKey(existing, key));
		if (row !== undefined) {
			row.attributes.push(
				...attributes.filter((value) => !row.attributes.includes(value)),
			);
			return;
		}
		const entry = findEntry(draft, key);
		const op = entry?.op;
		rows.push({
			type: key.type,
			name: key.name,
			shown: entry === undefined ? key.name : currentName(entry),
			target,
			attributes,
			edited: op === "update",
			unsaved: op === "create",
		});
	};
	for (const key of created) add(key, true, []);
	for (const closure of kept) {
		add(closure.key, true, []);
		for (const component of closure.cascade) {
			add(
				component,
				false,
				closure.required
					.filter((referrer) => sameKey(referrer, component))
					.map((referrer) => referrer.attribute),
			);
		}
	}
	const targets = [...created, ...kept.map((closure) => closure.key)];
	const unsaved = draftReferrers(
		draft,
		targets,
		[...targets, ...kept.flatMap((closure) => closure.cascade)],
		references,
	);
	for (const { key, attributes } of unsaved.required)
		add(key, false, attributes);

	const advisory = [
		...kept.flatMap((closure) => closure.advisory),
		...unsaved.advisory,
	].filter(
		(referrer, index, all) =>
			!rows.some((row) => sameKey(row, referrer)) &&
			all.findIndex(
				(other) =>
					sameKey(other, referrer) && other.attribute === referrer.attribute,
			) === index,
	);

	return {
		deletes: kept.map((closure) => ({
			key: closure.key,
			cascade: closure.cascade.length > 0,
			referrers: closure.cascade,
		})),
		created: [...created, ...unsaved.required.map(({ key }) => key)],
		rows,
		advisory,
	};
}

// Asks nothing: it removes only the creates it was given, and leaves nothing naming
// nothing.
export const isQuiet = (plan: DeletePlan) =>
	plan.deletes.length === 0 &&
	plan.rows.every((row) => row.target) &&
	plan.advisory.length === 0;

// `revertName` takes back a rename of a saved target, with its references, before the
// delete replaces its entry.
export function applyDeletePlan(
	draft: Draft,
	plan: DeletePlan,
	revertName: (draft: Draft, key: EntryKey) => Draft,
): Draft {
	let next = draft;
	for (const key of plan.created) {
		next = deleteComponent(next, key, { cascade: false, referrers: [] });
	}
	for (const { key, cascade, referrers } of plan.deletes) {
		next = deleteComponent(revertName(next, key), key, { cascade, referrers });
	}
	return next;
}
