import { t } from "@lingui/core/macro";
import type { FindAttribute } from "@tz-ps-conductor/sdk/expressions/check";
import type { NamedReference } from "@tz-ps-conductor/sdk/expressions/names";
import type {
	ConstraintCheckProblem,
	ConstraintQuantity,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { fieldOfFilterKey, wordsOf } from "@/features/expressions/utils";

// The framework's name as the server writes it in a refusal.
const FRAMEWORKS: Record<string, string> = {
	pypsa: "PyPSA",
	calliope: "Calliope",
};

/** The framework's name as the server writes it in a refusal, where it is known. */
export const frameworkLabel = (framework: string): string | undefined =>
	FRAMEWORKS[framework.toLowerCase()];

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
 * The names `named` uses that the framework does not have, in the server's words. A
 * name whose facts are not read yet is not one of them.
 */
export function unknownNames({
	named,
	facts,
	quantities,
	typesRead,
	framework,
}: {
	named: readonly NamedReference[];
	facts: Facts;
	quantities: readonly ConstraintQuantity[];
	typesRead: boolean;
	framework: string;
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
	return named.flatMap(({ type, step, attribute }) => {
		const fault = (message: string, at: { position: number; end: number }) => [
			{
				severity: "error" as const,
				message,
				position: at.position,
				end: at.end,
			},
		];
		const known = facts.isType(type.name);
		if (known !== true) {
			const name = type.name;
			return known === false ? fault(noType(name), type) : [];
		}
		if (
			step === undefined &&
			quantities.some(({ name }) => name === `${type.name}.${attribute?.name}`)
		) {
			return [];
		}
		if (!typesRead) {
			return [];
		}
		const through =
			step === undefined ? undefined : facts.find(type.name, step.name);
		if (step !== undefined && through === undefined) {
			const [owner, name] = [type.name, step.name];
			return facts.wanted.has(type.name)
				? []
				: fault(noAttribute(owner, name, false), step);
		}
		const owner = step === undefined ? type.name : through?.references;
		if (owner === undefined || attribute === undefined) {
			return [];
		}
		const name = attribute.name;
		return facts.find(owner, name) === undefined && !facts.wanted.has(owner)
			? fault(noAttribute(owner, name, step !== undefined), attribute)
			: [];
	});
}
