import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
	namedCalls,
	namedReferences,
} from "@tz-ps-conductor/sdk/expressions/names";
import { syntaxRefusal } from "@tz-ps-conductor/sdk/expressions/syntax";
import type { ConstraintCheckProblem } from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetFrameworkConstraintVocabularyQueryOptions,
	getGetFrameworkMeasuresQueryOptions,
	getGetFrameworkQueryOptions,
	getListFrameworkComponentTypesQueryOptions,
} from "@tz-ps-conductor/sdk/generated/registry/registry";
import { useCallback } from "react";
import { componentTypeQueryOptions } from "@/features/components/utils";
import {
	factsOf,
	frameworkLabel,
	measureFinder,
	unknownNames,
} from "@/features/expressions/names-check";

/**
 * A synchronous check of a constraint expression: the first error in its syntax, else in
 * the names it uses, judged only on the framework facts already read, so a name whose
 * facts are not read passes. A blank passes. Reads the framework's types, vocabulary
 * and measures while `framework` is given, so they are there by the first edit; a
 * type's fields it never reads.
 */
export function useInstantCheck(
	framework: string | undefined,
): (expression: string) => ConstraintCheckProblem | undefined {
	const queryClient = useQueryClient();
	const on = framework !== undefined;
	useQuery({
		...getListFrameworkComponentTypesQueryOptions(framework ?? ""),
		enabled: on,
	});
	useQuery({
		...getGetFrameworkConstraintVocabularyQueryOptions(framework ?? ""),
		enabled: on,
	});
	useQuery({
		...getGetFrameworkMeasuresQueryOptions(framework ?? ""),
		enabled: on,
	});
	return useCallback(
		(expression) => {
			if (expression.trim() === "") return undefined;
			const refusal = syntaxRefusal(expression, "constraint");
			if (refusal !== undefined) return { severity: "error", ...refusal };
			if (framework === undefined) return undefined;
			const types = queryClient.getQueryData(
				getListFrameworkComponentTypesQueryOptions(framework).queryKey,
			)?.items;
			const vocabulary = queryClient.getQueryData(
				getGetFrameworkConstraintVocabularyQueryOptions(framework).queryKey,
			)?.quantities;
			const facts = factsOf({
				vocabulary: vocabulary ?? [],
				typeNames: types?.map(({ component_type }) => component_type),
				fieldsOf: (type) => {
					const token = types?.find(
						({ component_type }) => component_type === type,
					)?.url_token;
					return token === undefined
						? undefined
						: queryClient.getQueryData(
								componentTypeQueryOptions(framework, token).queryKey,
							)?.fields;
				},
			});
			const measures = queryClient.getQueryData(
				getGetFrameworkMeasuresQueryOptions(framework).queryKey,
			);
			const declared = queryClient.getQueryData(
				getGetFrameworkQueryOptions(framework).queryKey,
			)?.name;
			// Without the vocabulary a quantity that is no field would read as unknown.
			return unknownNames({
				named: namedReferences(expression),
				calls: namedCalls(expression),
				facts,
				quantities: vocabulary ?? [],
				typesRead: types !== undefined && vocabulary !== undefined,
				framework,
				findMeasure:
					measures === undefined ? undefined : measureFinder(measures),
				shownFramework: declared ?? frameworkLabel(framework) ?? framework,
			})[0];
		},
		[queryClient, framework],
	);
}
