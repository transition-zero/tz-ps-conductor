import {
	type UseQueryResult,
	useQueries,
	useQuery,
} from "@tanstack/react-query";
import {
	checkConstraint,
	checkDerived,
	type FindAttribute,
	type FindMeasure,
} from "@tz-ps-conductor/sdk/expressions/check";
import { namedReferences } from "@tz-ps-conductor/sdk/expressions/names";
import {
	type Range,
	utf16Range,
} from "@tz-ps-conductor/sdk/expressions/position";
import type {
	ExpressionMode,
	SyntaxRefusal,
} from "@tz-ps-conductor/sdk/expressions/syntax";
import type { ComponentTypeDescription } from "@tz-ps-conductor/sdk/generated/model/componentTypeDescription";
import type { ConstraintQuantity } from "@tz-ps-conductor/sdk/generated/model/constraintQuantity";
import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model/fieldDescription";
import type { MeasureDescription } from "@tz-ps-conductor/sdk/generated/model/measureDescription";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import {
	getGetFrameworkMeasuresQueryOptions,
	getListFrameworkComponentTypesQueryOptions,
} from "@tz-ps-conductor/sdk/generated/registry/registry";
import { useMemo, useState } from "react";
import {
	fieldOfFilterKey,
	typeFieldsQueryOptions,
	wordsOf,
} from "./expression-fields";
import { findMeasure } from "./measures";

export interface LocalCheck {
	/** The browser's refusal of the text, in code points; none while a fact it needs is loading. */
	refusal: SyntaxRefusal | undefined;
	/** The types and attributes the framework does not have, in UTF-16 units. */
	unknown: Range[];
}

interface Facts {
	find: FindAttribute;
	findMeasure: FindMeasure;
	isType: (type: string) => boolean | undefined;
	/** Whether a fact asked for was still loading, or a measure was not listed. */
	isUnsure: () => boolean;
	/** The types whose fields were asked for and are not yet read. */
	wanted: Set<string>;
}

/**
 * The constraint or derived-value checks run in the browser on the live text, with each
 * named type's fields as the attribute facts. A measure the framework does not list is
 * left to the server, which alone knows whether it is unavailable, unpriced or not yet
 * supported.
 */
export function useLocalCheck({
	network,
	mode,
	vocabulary,
	expression,
}: {
	network: Network;
	mode: ExpressionMode;
	vocabulary: readonly ConstraintQuantity[];
	expression: string;
}): LocalCheck {
	const blank = expression.trim() === "";
	const types = useQuery({
		...getListFrameworkComponentTypesQueryOptions(network.framework),
		enabled: !blank,
	}).data;
	const measures = useQuery({
		...getGetFrameworkMeasuresQueryOptions(network.framework),
		enabled: !blank && mode === "derived",
	}).data;
	const named = useMemo(() => namedReferences(expression), [expression]);
	const [asked, setAsked] = useState<readonly string[]>([]);
	const described = useQueries({
		queries: asked.map((type) =>
			typeFieldsQueryOptions(network.framework, types, type),
		),
		combine: descriptionsOf,
	});

	const checked = useMemo(() => {
		if (blank) {
			return { refusal: undefined, unknown: [], wanted: new Set<string>() };
		}
		const facts = factsOf({
			mode,
			vocabulary,
			typeNames: types?.items.map(({ component_type }) => component_type),
			fieldsOf: (type) => {
				const index = asked.indexOf(type);
				return index < 0 ? undefined : described[index];
			},
			measures: measures && ((name) => findMeasure(measures, name)),
		});
		const result =
			mode === "constraint"
				? checkConstraint(expression, facts.find)
				: checkDerived(expression, facts.find, facts.findMeasure);
		const refusal =
			"refusal" in result && !facts.isUnsure() ? result.refusal : undefined;
		const unknown = named.flatMap(({ type, step, attribute }) => {
			const known = facts.isType(type.name);
			if (known !== true) {
				return known === false ? [type] : [];
			}
			if (
				mode === "constraint" &&
				step === undefined &&
				vocabulary.some(
					({ name }) => name === `${type.name}.${attribute?.name}`,
				)
			) {
				return [];
			}
			if (types === undefined) {
				return [];
			}
			const through =
				step === undefined ? undefined : facts.find(type.name, step.name);
			if (step !== undefined && through === undefined) {
				return facts.wanted.has(type.name) ? [] : [step];
			}
			const owner = step === undefined ? type.name : through?.references;
			if (owner === undefined || attribute === undefined) {
				return [];
			}
			return facts.find(owner, attribute.name) === undefined &&
				!facts.wanted.has(owner)
				? [attribute]
				: [];
		});
		return {
			refusal,
			unknown: unknown.map(({ position, end }) =>
				utf16Range(expression, position, end),
			),
			wanted: facts.wanted,
		};
	}, [
		blank,
		mode,
		vocabulary,
		types,
		asked,
		described,
		measures,
		expression,
		named,
	]);

	const wanted = [
		...named.map(({ type }) => type.name),
		...checked.wanted,
	].filter(
		(type, index, all) =>
			all.indexOf(type) === index &&
			!asked.includes(type) &&
			types?.items.some(({ component_type }) => component_type === type),
	);
	if (wanted.length > 0) {
		setAsked([...asked, ...wanted]);
	}
	return { refusal: checked.refusal, unknown: checked.unknown };
}

function descriptionsOf(
	results: UseQueryResult<ComponentTypeDescription>[],
): (readonly FieldDescription[] | undefined)[] {
	return results.map(({ data }) => data?.fields);
}

function factsOf({
	mode,
	vocabulary,
	typeNames,
	fieldsOf,
	measures,
}: {
	mode: ExpressionMode;
	vocabulary: readonly ConstraintQuantity[];
	typeNames: readonly string[] | undefined;
	fieldsOf: (type: string) => readonly FieldDescription[] | undefined;
	measures: ((name: string) => MeasureDescription | undefined) | undefined;
}): Facts {
	let unsure = false;
	const wanted = new Set<string>();
	const vocabularyTypes = new Set(
		vocabulary.map(({ name }) => name.split(".")[0] ?? ""),
	);
	const isType = (type: string) => {
		if (mode === "constraint" && vocabularyTypes.has(type)) {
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
		const field = fieldOfFilterKey(fields, attribute);
		const words = wordsOf(field);
		if (mode === "constraint") {
			const quantity = vocabulary.find(
				({ name }) => name === `${type}.${attribute}`,
			);
			if (quantity !== undefined) {
				return {
					kind: quantity.kind,
					overTime: words?.overTime ?? false,
					references: words?.references,
				};
			}
		}
		return words;
	};
	const findMeasureFacts: FindMeasure = (name) => {
		if (measures === undefined) {
			unsure = true;
			return undefined;
		}
		const measure = measures(name);
		if (measure === undefined) {
			unsure = true;
			return undefined;
		}
		return {
			overTime: measure.dimensions.includes("time"),
			componentTypes: measure.component_types ?? undefined,
		};
	};
	return {
		find,
		findMeasure: findMeasureFacts,
		isType,
		isUnsure: () => unsure,
		wanted,
	};
}
