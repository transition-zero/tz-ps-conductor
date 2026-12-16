import {
	type UseQueryResult,
	useQueries,
	useQuery,
} from "@tanstack/react-query";
import { namedCalls } from "@tz-ps-conductor/sdk/expressions/calls";
import { checkConstraint } from "@tz-ps-conductor/sdk/expressions/check";
import { namedReferences } from "@tz-ps-conductor/sdk/expressions/names";
import type {
	ComponentTypeDescription,
	ConstraintCheckProblem,
	FrameworkMeasures,
	Network,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetFrameworkConstraintVocabularyQueryOptions,
	getGetFrameworkMeasuresQueryOptions,
	getGetFrameworkQueryOptions,
	getListFrameworkComponentTypesQueryOptions,
} from "@tz-ps-conductor/sdk/generated/registry/registry";
import { useMemo, useState } from "react";
import { componentTypeQueryOptions } from "@/features/components/utils";
import {
	type Described,
	factsOf,
	frameworkLabel,
	measureFinder,
	unknownNames,
} from "@/features/expressions/names-check";

/**
 * The problems the browser finds in the constraint `expression` from the framework's
 * registry: the names it does not have, then the constraint check. Empty while a fact
 * it needs is loading.
 */
export function useLocalCheck({
	network,
	expression,
}: {
	network: Pick<Network, "framework">;
	expression: string;
}): ConstraintCheckProblem[] {
	const { framework } = network;
	const blank = expression.trim() === "";
	const types = useQuery({
		...getListFrameworkComponentTypesQueryOptions(framework),
		enabled: !blank,
	}).data?.items;
	const vocabulary = useQuery({
		...getGetFrameworkConstraintVocabularyQueryOptions(framework),
		enabled: !blank,
	}).data?.quantities;
	const measuresRead = useQuery({
		...getGetFrameworkMeasuresQueryOptions(framework),
		enabled: !blank,
	});
	// A failed read leaves the measures to the server's check.
	const measures =
		measuresRead.data ?? (measuresRead.isError ? NO_MEASURES : undefined);
	const frameworkRead = useQuery({
		...getGetFrameworkQueryOptions(framework),
		enabled: !blank,
	});
	const declaredName = frameworkRead.data?.name;
	const nameFailed = frameworkRead.isError;
	const named = useMemo(() => namedReferences(expression), [expression]);
	const calls = useMemo(() => namedCalls(expression), [expression]);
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
		if (blank || vocabulary === undefined) {
			return none;
		}
		const quantities = vocabulary;
		const facts = factsOf({
			vocabulary: quantities,
			typeNames: types?.map(({ component_type }) => component_type),
			fieldsOf: (type) => {
				const index = asked.indexOf(type);
				return index < 0 ? undefined : described[index];
			},
		});
		const label = frameworkLabel(framework);
		const shownName =
			declaredName ?? (nameFailed ? (label ?? framework) : undefined);
		const find = measures === undefined ? undefined : measureFinder(measures);
		const unknown = unknownNames({
			named,
			calls,
			facts,
			quantities,
			typesRead: types !== undefined,
			quantitiesRead: true,
			framework,
			findMeasure: shownName === undefined ? undefined : find,
			shownFramework: shownName ?? framework,
		});
		if (unknown.length > 0) {
			return { problems: unknown, wanted: facts.wanted };
		}
		// The checker asks only of a call the language does not name, and refuses one
		// the framework does not declare by the framework's name.
		let callsUnsure = false;
		const result = checkConstraint(
			expression,
			facts.find,
			(name) => {
				const found = find?.(name);
				callsUnsure ||=
					find === undefined ||
					(found === undefined && shownName === undefined);
				return found;
			},
			shownName ?? framework,
		);
		const refusal =
			"refusal" in result && !facts.isUnsure() && !callsUnsure
				? result.refusal
				: undefined;
		return {
			problems:
				refusal === undefined
					? []
					: [{ severity: "error" as const, ...refusal }],
			wanted: facts.wanted,
		};
	}, [
		blank,
		vocabulary,
		measures,
		declaredName,
		nameFailed,
		types,
		asked,
		described,
		expression,
		named,
		calls,
		framework,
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

const NO_MEASURES: FrameworkMeasures = { measures: [], built_ins: [] };

function descriptionsOf(
	results: UseQueryResult<ComponentTypeDescription>[],
): (Described | undefined)[] {
	return results.map(({ data }) => data);
}
