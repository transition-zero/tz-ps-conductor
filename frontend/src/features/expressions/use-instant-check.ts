import { useQuery, useQueryClient } from "@tanstack/react-query";
import { namedReferences } from "@tz-ps-conductor/sdk/expressions/names";
import { syntaxRefusal } from "@tz-ps-conductor/sdk/expressions/syntax";
import type { ConstraintCheckProblem } from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetFrameworkConstraintVocabularyQueryOptions,
	getListFrameworkComponentTypesQueryOptions,
} from "@tz-ps-conductor/sdk/generated/registry/registry";
import { useCallback } from "react";
import { componentTypeQueryOptions } from "@/features/components/utils";
import { factsOf, unknownNames } from "@/features/expressions/names-check";

/**
 * A synchronous check of a constraint expression: the first error in its syntax, else in
 * the names it uses, judged only on the framework facts already read, so a name whose
 * facts are still loading passes. A blank passes. Reads the framework's types and
 * vocabulary while `framework` is given, so they are there by the first edit.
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
			// Without the vocabulary a quantity that is no field would read as unknown.
			return unknownNames({
				named: namedReferences(expression),
				facts,
				quantities: vocabulary ?? [],
				typesRead: types !== undefined && vocabulary !== undefined,
				framework,
			})[0];
		},
		[queryClient, framework],
	);
}
