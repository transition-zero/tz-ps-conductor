import { useLingui } from "@lingui/react/macro";
import {
	type UseQueryResult,
	useQueries,
	useQuery,
} from "@tanstack/react-query";
import {
	checkConstraint,
	type FindAttribute,
	type FindMeasure,
} from "@tz-ps-conductor/sdk/expressions/check";
import { namedReferences } from "@tz-ps-conductor/sdk/expressions/names";
import type {
	ComponentTypeDescription,
	ConstraintCheckProblem,
	ConstraintQuantity,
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
import { fieldOfFilterKey, wordsOf } from "@/features/expressions/utils";

// The framework's name as the server writes it in a refusal.
const FRAMEWORKS: Record<string, string> = {
	pypsa: "PyPSA",
	calliope: "Calliope",
};

interface Facts {
	find: FindAttribute;
	isType: (type: string) => boolean | undefined;
	/** Whether a fact asked for was still loading. */
	isUnsure: () => boolean;
	/** The types whose fields were asked for and are not yet read. */
	wanted: Set<string>;
}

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
	const { t } = useLingui();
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
		// In the server's words, so the text holds when its answer comes.
		const label = FRAMEWORKS[framework.toLowerCase()];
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
					return known === false ? fault(noType(name), type) : [];
				}
				if (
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
			},
		);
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

function factsOf({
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
