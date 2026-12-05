import { t } from "@lingui/core/macro";
import type {
	FindAttribute,
	FindMeasure,
} from "@tz-ps-conductor/sdk/expressions/check";
import {
	OBJECTIVE,
	resolveAlias,
	signatureOf,
} from "@tz-ps-conductor/sdk/expressions/functions";
import type {
	NameAt,
	NamedReference,
} from "@tz-ps-conductor/sdk/expressions/names";
import type {
	ConstraintCheckProblem,
	ConstraintQuantity,
	FieldDescription,
	FrameworkMeasures,
} from "@tz-ps-conductor/sdk/generated/model";
import { fieldOfFilterKey, wordsOf } from "@/features/expressions/utils";

// The framework's name as the server writes it in a refusal.
const FRAMEWORKS: Record<string, string> = {
	pypsa: "PyPSA",
	calliope: "Calliope",
};

export const frameworkLabel = (framework: string): string | undefined =>
	FRAMEWORKS[framework.toLowerCase()];

export function measureFinder({
	measures,
	built_ins,
}: FrameworkMeasures): FindMeasure {
	return (name) => {
		const found = [...measures, ...built_ins].find(
			(measure) => measure.name === name,
		);
		return (
			found && {
				overTime: found.dimensions.includes("time"),
				componentTypes: found.component_types ?? undefined,
			}
		);
	};
}

export interface Facts {
	find: FindAttribute;
	isType: (type: string) => boolean | undefined;
	/** Whether a fact asked for was still loading. */
	isUnsure: () => boolean;
	/** The types whose fields were asked for and are not yet read. */
	wanted: Set<string>;
}

/**
 * What a check knows of a framework's names: `typeNames` is undefined while the types
 * are read, and `fieldsOf` answers undefined for a type whose fields are not yet read.
 */
export function factsOf({
	vocabulary,
	typeNames,
	fieldsOf,
}: {
	vocabulary: readonly ConstraintQuantity[];
	typeNames: readonly string[] | undefined;
	fieldsOf: (type: string) => readonly FieldDescription[] | undefined;
}): Facts {
	let unsure = false;
	const wanted = new Set<string>();
	const vocabularyTypes = new Set(
		vocabulary.map(({ name }) => name.split(".")[0] ?? ""),
	);
	const isType = (type: string) => {
		if (vocabularyTypes.has(type)) {
			return true;
		}
		return typeNames === undefined ? undefined : typeNames.includes(type);
	};
	// Undefined while the type's fields load; none for a type the framework lacks.
	const fieldsFor = (type: string) => {
		if (typeNames === undefined) {
			unsure = true;
			return undefined;
		}
		if (!typeNames.includes(type)) {
			return [];
		}
		const fields = fieldsOf(type);
		if (fields === undefined) {
			unsure = true;
			wanted.add(type);
		}
		return fields;
	};
	const find: FindAttribute = (type, attribute) => {
		const fields = fieldsFor(type);
		if (fields === undefined) {
			return undefined;
		}
		const words = wordsOf(fieldOfFilterKey(fields, attribute));
		const quantity = vocabulary.find(
			({ name }) => name === `${type}.${attribute}`,
		);
		return quantity === undefined
			? words
			: {
					kind: quantity.kind,
					overTime: words?.overTime ?? false,
					references: words?.references,
				};
	};
	return {
		find,
		isType,
		isUnsure: () => unsure,
		wanted,
	};
}

/**
 * The names `named` and `calls` use that the framework does not have, in the server's
 * words. A name whose facts are not read yet is not one of them: `findMeasure` is
 * undefined until the measures are read. `shownFramework` is the framework's name as it
 * declares itself.
 */
export function unknownNames({
	named,
	calls,
	facts,
	quantities,
	typesRead,
	framework,
	findMeasure,
	shownFramework,
}: {
	named: readonly NamedReference[];
	calls: readonly NameAt[];
	facts: Facts;
	quantities: readonly ConstraintQuantity[];
	typesRead: boolean;
	framework: string;
	findMeasure: FindMeasure | undefined;
	shownFramework: string;
}): ConstraintCheckProblem[] {
	const label = frameworkLabel(framework);
	const noType = (name: string) => {
		const quoted = `\`${name}\``;
		return label === undefined
			? t`There is no component type ${name}.`
			: t`${label} has no component type ${quoted}.`;
	};
	// A constraint names its quantities from the type it starts at; past a step, a
	// name is an attribute like any other.
	const noAttribute = (owner: string, name: string, stepped: boolean) => {
		const written = `\`${owner}.${name}\``;
		if (label !== "PyPSA" || stepped) {
			return t`${written} is not an attribute.`;
		}
		const held = quantities
			.filter((quantity) => quantity.name.startsWith(`${owner}.`))
			.map((quantity) => `\`${quantity.name}\``);
		if (held.length === 0) {
			return t`${written} is not a quantity a constraint can use. ${owner} has no quantity.`;
		}
		const last = held.at(-1) ?? "";
		const rest = held.slice(0, -1).join(", ");
		const list = held.length < 2 ? last : t`${rest} and ${last}`;
		return t`${written} is not a quantity a constraint can use. ${owner}'s quantities are ${list}.`;
	};
	const fault = (message: string, at: { position: number; end: number }) => [
		{
			severity: "error" as const,
			message,
			position: at.position,
			end: at.end,
		},
	];
	// Only PyPSA filters by a type's fields; Calliope filters by a cell's dimensions.
	const unknownFilters = (
		type: string,
		filters: NamedReference["filters"],
	): ConstraintCheckProblem[] =>
		label !== "PyPSA" || !typesRead
			? []
			: filters.flatMap(({ key, step }) => {
					if (key.name === "name" && step === undefined) return [];
					const found = facts.find(type, key.name);
					if (found === undefined) {
						const written = `\`${key.name}\``;
						return facts.wanted.has(type)
							? []
							: fault(t`${type} cannot be filtered by ${written}.`, key);
					}
					const target = found.references;
					if (step === undefined || target === undefined) return [];
					return facts.find(target, step.name) === undefined &&
						!facts.wanted.has(target)
						? fault(noAttribute(target, step.name, true), step)
						: [];
				});
	// A constraint can use no measure, nor `objective`; only the language's functions.
	const unknownCalls = calls.flatMap((call) => {
		const name = resolveAlias(call.name);
		if (signatureOf(name) !== undefined) return [];
		const written = `\`${name}\``;
		if (name === OBJECTIVE || findMeasure?.(name) !== undefined)
			return fault(
				t`${written} is a result, which a constraint can't use.`,
				call,
			);
		return findMeasure === undefined
			? []
			: fault(
					t`${written} is not a function or a measure of a ${shownFramework} network.`,
					call,
				);
	});
	const unknownReferences = named.flatMap(
		({ type, step, attribute, filters }) => {
			const known = facts.isType(type.name);
			if (known !== true) {
				const name = type.name;
				return known === false ? fault(noType(name), type) : [];
			}
			const filtered = unknownFilters(type.name, filters);
			if (
				step === undefined &&
				quantities.some(
					({ name }) => name === `${type.name}.${attribute?.name}`,
				)
			) {
				return filtered;
			}
			if (!typesRead) {
				return [];
			}
			const through =
				step === undefined ? undefined : facts.find(type.name, step.name);
			if (step !== undefined && through === undefined) {
				const [owner, name] = [type.name, step.name];
				return facts.wanted.has(type.name)
					? filtered
					: [...fault(noAttribute(owner, name, false), step), ...filtered];
			}
			const owner = step === undefined ? type.name : through?.references;
			if (owner === undefined || attribute === undefined) {
				return filtered;
			}
			const name = attribute.name;
			return facts.find(owner, name) === undefined && !facts.wanted.has(owner)
				? [
						...fault(noAttribute(owner, name, step !== undefined), attribute),
						...filtered,
					]
				: filtered;
		},
	);
	return [...unknownReferences, ...unknownCalls];
}
