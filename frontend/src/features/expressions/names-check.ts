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
	ComponentTypeDescription,
	ConstraintCheckProblem,
	ConstraintQuantity,
	FieldDescription,
	FrameworkMeasures,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	fieldOfFilterKey,
	targetOf,
	wordsOf,
} from "@/features/expressions/utils";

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

export type Described = Pick<
	ComponentTypeDescription,
	"fields" | "port_families"
>;

const NOTHING: Described = { fields: [], port_families: [] };

// As the server's lookup reads a name: a declared field, or for a filter key the one
// it reads, else a member of the first port family whose pattern it matches in full,
// described as the family's base field.
function fieldIn(
	{ fields, port_families }: Described,
	name: string,
	filterKey: boolean,
): FieldDescription | undefined {
	const declared = filterKey
		? fieldOfFilterKey(fields, name)
		: fields.find((field) => field.name === name);
	if (declared !== undefined) return declared;
	const family = port_families.find(({ pattern }) =>
		new RegExp(pattern).test(name),
	);
	const base = fields.find((field) => field.name === family?.base);
	return family === undefined || base === undefined
		? undefined
		: { ...base, name, references: family.references };
}

export interface Facts {
	/** As the server's check reads an attribute, through a filter key's alias. */
	find: FindAttribute;
	/** As the server names an attribute, which takes no filter key's alias. */
	findNamed: FindAttribute;
	/**
	 * The field the filter key `key` reads on `type`: undefined for a key it lacks, or
	 * while its fields load (then `wanted` holds the type).
	 */
	fieldOf: (type: string, key: string) => FieldDescription | undefined;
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
	fieldsOf: (type: string) => Described | undefined;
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
			return NOTHING;
		}
		const described = fieldsOf(type);
		if (described === undefined) {
			unsure = true;
			wanted.add(type);
		}
		return described;
	};
	const fieldOf = (type: string, key: string) => {
		const described = fieldsFor(type);
		return described === undefined ? undefined : fieldIn(described, key, true);
	};
	const lookup = (type: string, attribute: string, filterKey: boolean) => {
		const described = fieldsFor(type);
		if (described === undefined) {
			return undefined;
		}
		const words = wordsOf(fieldIn(described, attribute, filterKey));
		const quantity = vocabulary.find(
			({ name }) => name === `${type}.${attribute}`,
		);
		return quantity === undefined
			? words
			: {
					kind: quantity.kind,
					overTime: words?.overTime ?? false,
					references: words?.references,
					pairedInput: words?.pairedInput,
				};
	};
	return {
		find: (type, attribute) => lookup(type, attribute, true),
		findNamed: (type, attribute) => lookup(type, attribute, false),
		fieldOf,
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
	quantitiesRead,
	framework,
	findMeasure,
	shownFramework,
}: {
	named: readonly NamedReference[];
	calls: readonly NameAt[];
	facts: Facts;
	quantities: readonly ConstraintQuantity[];
	// Whether the framework's types are read, which PyPSA's names need with the fields;
	// and its vocabulary, which names Calliope's quantities, and any other framework's.
	typesRead: boolean;
	quantitiesRead: boolean;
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
		if (!quantitiesRead) {
			return t`${written} is not a quantity a constraint can use.`;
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
	const either = (names: readonly string[]) => {
		const quoted = names.map((name) => `\`${name}\``);
		const last = quoted.at(-1) ?? "";
		const rest = quoted.slice(0, -1).join(", ");
		return quoted.length < 2 ? last : t`${rest} or ${last}`;
	};
	const holders = [
		...new Set(quantities.map(({ name }) => name.split(".")[0] ?? "")),
	];
	// As the server words it, a type Calliope lacks holds no quantity either.
	const noHolder = (type: NameAt) => {
		const named = `\`${type.name}\``;
		const list = either(holders);
		return fault(t`Calliope has no quantity on ${named}. Use ${list}.`, type);
	};
	// Calliope names a quantity by its attribute alone, on any type that holds one, and
	// filters it by the keys the vocabulary lists for it, with no step through one.
	const calliopeProblems = ({
		type,
		step,
		attribute,
		filters,
	}: NamedReference): ConstraintCheckProblem[] => {
		if (!quantitiesRead) return [];
		if (!holders.includes(type.name)) return noHolder(type);
		if (attribute === undefined) return [];
		if (step !== undefined)
			return fault(t`A Calliope constraint can't follow a reference.`, step);
		const quantity = quantities.find(
			({ name }) => name.slice(name.indexOf(".") + 1) === attribute.name,
		);
		const held = `\`${attribute.name}\``;
		if (quantity === undefined) {
			return fault(t`Calliope has no quantity ${held}.`, attribute);
		}
		const list = either(quantity.filter_keys);
		return filters.flatMap(({ key, step }) => {
			if (step === undefined && quantity.filter_keys.includes(key.name))
				return [];
			const written = `\`${key.name}\``;
			return fault(
				t`${held} cannot be filtered by ${written}. Use ${list}.`,
				key,
			);
		});
	};
	const unknownFilters = (
		type: string,
		filters: NamedReference["filters"],
	): ConstraintCheckProblem[] =>
		label !== "PyPSA" || !typesRead
			? []
			: filters.flatMap(({ key, step }) => {
					if (key.name === "name" && step === undefined) return [];
					const found = facts.fieldOf(type, key.name);
					if (found === undefined ? !facts.wanted.has(type) : found.is_output) {
						const written = `\`${key.name}\``;
						return fault(t`${type} cannot be filtered by ${written}.`, key);
					}
					const target = targetOf(found);
					if (step === undefined || target === undefined) return [];
					return facts.findNamed(target, step.name) === undefined &&
						!facts.wanted.has(target)
						? fault(noAttribute(target, step.name, true), step)
						: [];
				});
	// A constraint can use no measure, nor `objective`; only the language's functions.
	const unknownCalls = calls.flatMap((call) => {
		const name = resolveAlias(call.name);
		const written = `\`${call.name}\``;
		const result = name === OBJECTIVE;
		if (!result && signatureOf(name) !== undefined) return [];
		if (result || findMeasure?.(name) !== undefined)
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
	// PyPSA names a quantity by a field, which its fields alone prove unknown.
	const attributesRead = typesRead && (label === "PyPSA" || quantitiesRead);
	const unknownReferences = named.flatMap((reference) => {
		const { type, step, attribute, filters } = reference;
		const known = facts.isType(type.name);
		if (known === false && label === "Calliope" && quantitiesRead)
			return noHolder(type);
		if (known !== true) {
			const name = type.name;
			return known === false ? fault(noType(name), type) : [];
		}
		if (label === "Calliope") return calliopeProblems(reference);
		const filtered = unknownFilters(type.name, filters);
		if (
			step === undefined &&
			quantities.some(({ name }) => name === `${type.name}.${attribute?.name}`)
		) {
			return filtered;
		}
		if (!attributesRead) {
			return filtered;
		}
		const through =
			step === undefined ? undefined : facts.findNamed(type.name, step.name);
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
		return facts.findNamed(owner, name) === undefined &&
			!facts.wanted.has(owner)
			? [
					...fault(noAttribute(owner, name, step !== undefined), attribute),
					...filtered,
				]
			: filtered;
	});
	return [...unknownReferences, ...unknownCalls];
}
