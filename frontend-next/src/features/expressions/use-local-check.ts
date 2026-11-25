import { useLingui } from "@lingui/react/macro";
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
import type { ExpressionMode } from "@tz-ps-conductor/sdk/expressions/syntax";
import type {
	ComponentTypeDescription,
	ConstraintCheckProblem,
	ConstraintQuantity,
	FieldDescription,
	MeasureDescription,
	Network,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetFrameworkConstraintVocabularyQueryOptions,
	getGetFrameworkMeasuresQueryOptions,
	getListFrameworkComponentTypesQueryOptions,
} from "@tz-ps-conductor/sdk/generated/registry/registry";
import { useMemo, useState } from "react";
import { componentTypeQueryOptions } from "@/features/components/utils";
import {
	fieldOfFilterKey,
	measuresOf,
	wordsOf,
} from "@/features/expressions/utils";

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
 * The problems the browser finds in `expression` from the framework's registry: the
 * names it does not have, then the constraint or derived-value check. A measure the
 * framework does not list is left to the server, which alone knows whether it is
 * unavailable, unpriced or not yet supported. Empty while a fact it needs is loading.
 */
export function useLocalCheck({
	network,
	mode,
	expression,
}: {
	network: Pick<Network, "framework">;
	mode: ExpressionMode;
	expression: string;
}): ConstraintCheckProblem[] {
	const { t } = useLingui();
	const { framework } = network;
	const blank = expression.trim() === "";
	const types = useQuery({
		...getListFrameworkComponentTypesQueryOptions(framework),
		enabled: !blank,
	}).data?.items;
	const vocabulary = useQuery({
		...getGetFrameworkConstraintVocabularyQueryOptions(framework),
		enabled: !blank && mode === "constraint",
	}).data?.quantities;
	const measures = useQuery({
		...getGetFrameworkMeasuresQueryOptions(framework),
		enabled: !blank && mode === "derived",
	}).data;
	const named = useMemo(() => namedReferences(expression), [expression]);
	const [asked, setAsked] = useState<readonly string[]>([]);
	const tokenOf = (type: string) =>
		types?.find(({ component_type }) => component_type === type)?.url_token;
	const described = useQueries({
		queries: asked.map((type) => ({
			...componentTypeQueryOptions(framework, tokenOf(type) ?? ""),
			enabled: tokenOf(type) !== undefined,
		})),
		combine: descriptionsOf,
	});

	const checked = useMemo(() => {
		const none = { problems: [], wanted: new Set<string>() };
		if (blank || (mode === "constraint" && vocabulary === undefined)) {
			return none;
		}
		const quantities = vocabulary ?? [];
		const facts = factsOf({
			mode,
			vocabulary: quantities,
			typeNames: types?.map(({ component_type }) => component_type),
			fieldsOf: (type) => {
				const index = asked.indexOf(type);
				return index < 0 ? undefined : described[index];
			},
			measures: measures && ((name) => findMeasure(measures, name)),
		});
		const unknown: ConstraintCheckProblem[] = named.flatMap(
			({ type, step, attribute }) => {
				const fault = (
					message: string,
					at: { position: number; end: number },
				) => [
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
					return known === false
						? fault(t`There is no component type ${name}.`, type)
						: [];
				}
				if (
					mode === "constraint" &&
					step === undefined &&
					quantities.some(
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
					const [owner, name] = [type.name, step.name];
					return facts.wanted.has(type.name)
						? []
						: fault(t`${owner} has no attribute ${name}.`, step);
				}
				const owner = step === undefined ? type.name : through?.references;
				if (owner === undefined || attribute === undefined) {
					return [];
				}
				const name = attribute.name;
				return facts.find(owner, name) === undefined && !facts.wanted.has(owner)
					? fault(t`${owner} has no attribute ${name}.`, attribute)
					: [];
			},
		);
		if (unknown.length > 0) {
			return { problems: unknown, wanted: facts.wanted };
		}
		const result =
			mode === "constraint"
				? checkConstraint(expression, facts.find)
				: checkDerived(expression, facts.find, facts.findMeasure);
		const refusal =
			"refusal" in result && !facts.isUnsure() ? result.refusal : undefined;
		return {
			problems:
				refusal === undefined
					? []
					: [{ severity: "error" as const, ...refusal }],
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
		t,
	]);

	const wanted = [
		...named.map(({ type }) => type.name),
		...checked.wanted,
	].filter(
		(type, index, all) =>
			all.indexOf(type) === index &&
			!asked.includes(type) &&
			types?.some(({ component_type }) => component_type === type),
	);
	if (wanted.length > 0) {
		setAsked([...asked, ...wanted]);
	}
	return checked.problems;
}

function descriptionsOf(
	results: UseQueryResult<ComponentTypeDescription>[],
): (readonly FieldDescription[] | undefined)[] {
	return results.map(({ data }) => data?.fields);
}

function findMeasure(
	published: Parameters<typeof measuresOf>[0],
	name: string,
): MeasureDescription | undefined {
	return measuresOf(published).find((measure) => measure.name === name);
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
		const words = wordsOf(fieldOfFilterKey(fields, attribute));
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
		const measure = measures?.(name);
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
