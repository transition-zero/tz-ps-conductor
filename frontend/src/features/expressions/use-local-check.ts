import {
	type UseQueryResult,
	useQueries,
	useQuery,
} from "@tanstack/react-query";
import {
	checkConstraint,
	type FindMeasure,
} from "@tz-ps-conductor/sdk/expressions/check";
import { namedReferences } from "@tz-ps-conductor/sdk/expressions/names";
import type {
	ComponentTypeDescription,
	ConstraintCheckProblem,
	FieldDescription,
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
	factsOf,
	frameworkLabel,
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
		const unknown = unknownNames({
			named,
			facts,
			quantities,
			typesRead: types !== undefined,
			framework,
		});
		if (unknown.length > 0) {
			return { problems: unknown, wanted: facts.wanted };
		}
		const shownName =
			declaredName ?? (nameFailed ? (label ?? framework) : undefined);
		// The checker asks only of a call the language does not name, and refuses one
		// the framework does not declare by the framework's name.
		let callsUnsure = false;
		const find = measures === undefined ? undefined : measureFinder(measures);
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

function measureFinder({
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

function descriptionsOf(
	results: UseQueryResult<ComponentTypeDescription>[],
): (readonly FieldDescription[] | undefined)[] {
	return results.map(({ data }) => data?.fields);
}
