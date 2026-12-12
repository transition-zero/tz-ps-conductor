import {
	CONSTRAINT_FUNCTIONS,
	type Completion,
	LANGUAGE_FUNCTIONS,
	offersFor,
} from "@tz-ps-conductor/sdk/expressions/completion";
import {
	type ExpressionMode,
	PERIODS,
	ROLLING,
} from "@tz-ps-conductor/sdk/expressions/syntax";
import type {
	AttributeKind,
	ConstraintQuantity,
	FieldDescription,
	MeasureDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	fieldOfFilterKey,
	isNumeric,
	targetOf,
} from "@/features/expressions/utils";

export interface Offer {
	text: string;
	label?: string;
	hint?: string;
	/** What accepting it writes, where that is not `text`. */
	insert?: string;
	/** A function: accepting it writes its brackets, or steps into ones already there. */
	call?: true;
}

export interface OfferSources {
	mode: ExpressionMode;
	/** Every component type, which a derived value may name. */
	types: readonly string[];
	vocabulary: readonly ConstraintQuantity[];
	measures: readonly MeasureDescription[];
	/** The values held for the filter key being completed. */
	values: readonly string[];
	/** The completed type's fields; undefined while they load. */
	fields: readonly FieldDescription[] | undefined;
	/** The type a step names, and its fields; undefined while they load. */
	target: string | undefined;
	targetFields: readonly FieldDescription[] | undefined;
	words: { function: string; kinds: Record<AttributeKind, string> };
}

const DIMENSIONS = ["components", "time"];

/** What the completion at the cursor offers, from the framework's registry and the network's values. */
export function offersOf(
	completion: Completion | undefined,
	sources: OfferSources,
): Offer[] {
	if (completion === undefined) {
		return [];
	}
	const { mode, vocabulary, words } = sources;
	const fields = sources.fields ?? [];
	const quantities = vocabulary.map((quantity) => {
		const [type = "", attribute = ""] = quantity.name.split(".");
		return { ...quantity, type, attribute };
	});
	const call = (text: string, hint?: string): Offer => ({
		text,
		hint,
		call: true,
	});
	if (completion.kind === "type") {
		if (mode === "constraint") {
			const types = [...new Set(quantities.map(({ type }) => type))];
			return [
				...offersFor(completion, types).map((text) => ({ text })),
				...offersFor(completion, CONSTRAINT_FUNCTIONS).map((text) =>
					call(text, words.function),
				),
			];
		}
		const measures = sources.measures.map(({ name }) => name);
		const functions = LANGUAGE_FUNCTIONS.filter(
			(name) => !measures.includes(name),
		);
		return [
			...offersFor(completion, sources.types).map((text) => ({ text })),
			...offersFor(completion, functions).map((text) =>
				call(text, words.function),
			),
			...offersFor(completion, measures).map((text) => call(text)),
			...keywordOffers(completion),
		];
	}
	if (completion.kind === "keyword") {
		return mode === "derived" ? keywordOffers(completion) : [];
	}
	if (completion.kind === "over") {
		// A window is a constraint's alone, so only a constraint offers one.
		const values =
			mode === "constraint" ? [...DIMENSIONS, ...PERIODS] : DIMENSIONS;
		return [
			...offersFor(completion, values).map((text) => ({ text })),
			...offersFor(completion, mode === "constraint" ? [ROLLING] : []).map(
				(text) => call(text),
			),
		];
	}
	if (completion.kind === "attribute") {
		// An attribute is offered only once its label has loaded.
		if (completion.step !== undefined) {
			return sources.target === undefined || sources.targetFields === undefined
				? []
				: attributeOffers(completion, sources.target, {
						...sources,
						fields: sources.targetFields,
					});
		}
		if (sources.fields === undefined) {
			return [];
		}
		const steps = fields
			.map((field) => ({ field, target: targetOf(field) }))
			.filter(({ target }) => target !== undefined);
		return [
			...attributeOffers(completion, completion.type, sources),
			...offersFor(
				completion,
				steps.map(({ field }) => field.name),
			).map((text) => ({
				text,
				hint: `→ ${steps.find(({ field }) => field.name === text)?.target}`,
			})),
		];
	}
	if (completion.kind === "key") {
		if (completion.step !== undefined) {
			const inputs = (sources.targetFields ?? [])
				.filter(({ kind }) => kind === "input")
				.map(({ name }) => name);
			return offersFor(completion, inputs).map((text) => ({ text }));
		}
		const held = quantities.filter(({ type }) => type === completion.type);
		const keys =
			mode === "derived"
				? [
						"name",
						...fields
							.filter(({ kind }) => kind === "input")
							.map(({ name }) => name),
					]
				: [...new Set(held.flatMap(({ filter_keys }) => filter_keys))];
		return offersFor(completion, keys).map((text) => {
			const target = targetOf(fieldOfFilterKey(fields, text));
			return target === undefined ? { text } : { text, hint: `→ ${target}` };
		});
	}
	return offersFor(completion, sources.values).map((text) => ({ text }));
}

// A condition is a derived value's alone, so only a derived value offers its keywords.
function keywordOffers(
	completion: Extract<Completion, { kind: "type" | "keyword" }>,
): Offer[] {
	return offersFor(completion, completion.keywords).map((text) => ({
		text,
		insert: `${text} `,
	}));
}

// A constraint offers the vocabulary's quantities; a derived value any number the type
// holds, results included.
function attributeOffers(
	completion: Completion,
	type: string,
	{ mode, vocabulary, fields = [], words }: OfferSources,
): Offer[] {
	const kinds = new Map<string, AttributeKind>(
		mode === "derived"
			? fields.filter(isNumeric).map(({ name, kind }) => [name, kind])
			: vocabulary
					.filter(({ name }) => name.startsWith(`${type}.`))
					.map(({ name, kind }) => [name.slice(type.length + 1), kind]),
	);
	return offersFor(completion, [...kinds.keys()]).map((text) => {
		const field = fields.find(({ name }) => name === text);
		const kind = kinds.get(text);
		return {
			text,
			label: field?.display_name,
			hint: kind && words.kinds[kind],
		};
	});
}
