import type { QueryClient } from "@tanstack/react-query";
import { getGetComponentReferrersQueryOptions } from "#/sdk/generated/components/components";
import type { ComponentReferrer } from "#/sdk/generated/model/componentReferrer";
import type { ComponentReferrers } from "#/sdk/generated/model/componentReferrers";
import type { ComponentTypeDescription } from "#/sdk/generated/model/componentTypeDescription";
import type { FieldReference } from "#/sdk/generated/model/fieldReference";
import { getGetFrameworkComponentTypeQueryOptions } from "#/sdk/generated/registry/registry";
import {
	type Attributes,
	type CreateEntry,
	currentName,
	type Draft,
	deleteComponent,
	deletedBy,
	type EntryKey,
	findEntry,
	type IncomingField,
} from "../draft/draft";
import { portMemberNumber } from "../port-member";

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
// none. `edited` marks a component whose draft edits the delete drops; `unsaved` one
// the draft creates.
export interface PlannedRow extends EntryKey {
	target: boolean;
	attributes: string[];
	edited: boolean;
	unsaved: boolean;
}

export interface DeletePlan {
	deletes: PlannedDelete[];
	// Draft creates the plan removes, targets or referrers, which only leave the draft.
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

// Keyed by url token; a create of a type `descriptions` lacks is not looked at.
export interface DraftReferences {
	descriptions: ReadonlyMap<string, ComponentTypeDescription>;
	typeNames: ReadonlyMap<string, string>;
}

function referenceOf(
	description: ComponentTypeDescription,
	attribute: string,
): FieldReference | null {
	const field = description.fields.find((each) => each.name === attribute);
	if (field !== undefined) {
		return field.references;
	}
	return (
		description.port_families.find(
			(family) => portMemberNumber(family.name, attribute) !== undefined,
		)?.references ?? null
	);
}

const typeKey = (name: unknown) =>
	typeof name === "string" ? name.trim().toLowerCase() : undefined;

function requiringAttributes(
	description: ComponentTypeDescription,
	body: Attributes,
	typeName: string,
	names: readonly string[],
): string[] {
	return Object.entries(body)
		.filter(([attribute, value]) => {
			if (typeof value !== "string" || !names.includes(value)) {
				return false;
			}
			const reference = referenceOf(description, attribute);
			if (
				reference?.kind !== "component" ||
				reference.strength !== "required"
			) {
				return false;
			}
			return reference.type_from_field === null
				? reference.component_types.some(
						(type) => typeKey(type) === typeKey(typeName),
					)
				: typeKey(body[reference.type_from_field]) === typeKey(typeName);
		})
		.map(([attribute]) => attribute);
}

// The server's cascade would take these on save, but the referrers read cannot see
// them, so the plan finds them itself and removes their creates instead.
function draftReferrers(
	draft: Draft,
	targets: readonly EntryKey[],
	reached: readonly EntryKey[],
	{ descriptions, typeNames }: DraftReferences,
): { key: EntryKey; attributes: string[] }[] {
	const names = (key: EntryKey) => {
		const entry = findEntry(draft, key);
		return entry === undefined ? [key.name] : [key.name, currentName(entry)];
	};
	const attributesNaming = (entry: CreateEntry, key: EntryKey) => {
		const description = descriptions.get(entry.type);
		return description === undefined
			? []
			: requiringAttributes(
					description,
					entry.body,
					typeNames.get(key.type) ?? key.type,
					names(key),
				);
	};
	const creates = draft.entries.filter(
		(entry): entry is CreateEntry => entry.op === "create",
	);
	const closure = [...reached];
	const found: { key: EntryKey; attributes: string[] }[] = [];
	for (let grew = true; grew; ) {
		grew = false;
		for (const entry of creates) {
			if (
				closure.some((key) => same(key, entry)) ||
				!closure.some((key) => attributesNaming(entry, key).length > 0)
			) {
				continue;
			}
			const key = { type: entry.type, name: entry.name };
			closure.push(key);
			found.push({
				key,
				attributes: targets.flatMap((target) =>
					attributesNaming(entry, target),
				),
			});
			grew = true;
		}
	}
	return found;
}

// A target inside another target's closure joins the draft only through that one's
// cascade, so the batch never names a component an earlier cascade took.
export function planDeletes(
	draft: Draft,
	readings: readonly DeleteReading[],
	created: readonly EntryKey[] = [],
	references?: DraftReferences,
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
			unsaved: findEntry(draft, key)?.op === "create",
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
	const targets = [...created, ...kept.map((closure) => closure.key)];
	const unsaved =
		references === undefined
			? []
			: draftReferrers(
					draft,
					targets,
					[...targets, ...kept.flatMap((closure) => closure.cascade)],
					references,
				);
	for (const { key, attributes } of unsaved) {
		add(key, false, attributes);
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
		created: [...created, ...unsaved.map(({ key }) => key)],
		rows,
		advisory,
	};
}

export function readReferrers(
	queryClient: QueryClient,
	{
		project,
		network,
		version,
	}: { project: string; network: string; version: string | undefined },
	saved: readonly EntryKey[],
): Promise<DeleteReading[]> {
	return Promise.all(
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
}

export function isCascade(plan: DeletePlan): boolean {
	return plan.rows.some((row) => !row.target);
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

export async function readDraftReferences(
	queryClient: QueryClient,
	framework: string,
	draft: Draft | undefined,
	typeNames: ReadonlyMap<string, string>,
): Promise<DraftReferences> {
	const types = new Set(
		(draft?.entries ?? [])
			.filter((entry) => entry.op === "create")
			.map((entry) => entry.type),
	);
	const descriptions = await Promise.all(
		[...types].map(
			async (type) =>
				[
					type,
					await queryClient.fetchQuery(
						getGetFrameworkComponentTypeQueryOptions(framework, type),
					),
				] as const,
		),
	);
	return { descriptions: new Map(descriptions), typeNames };
}
