import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { readReference, referenceAt } from "#/lib/expressions/reference";
import type { ExpressionMode } from "#/lib/expressions/syntax";
import type { Network } from "#/sdk/generated/model/network";
import { getListFrameworkComponentTypesQueryOptions } from "#/sdk/generated/registry/registry";
import { targetOf, typeFieldsQueryOptions, wordsOf } from "./expression-fields";

/** The reference at the cursor, in words. */
export function ExpressionReference({
	network,
	mode,
	text,
	cursor,
	id,
}: {
	network: Network;
	mode: ExpressionMode;
	text: string;
	/** In UTF-16 units, as the textarea counts. */
	cursor: number;
	/** For the textarea's `aria-describedby`. */
	id: string;
}) {
	const reference = useMemo(
		() => referenceAt(text, cursor, mode),
		[text, cursor, mode],
	);
	const types = useQuery({
		...getListFrameworkComponentTypesQueryOptions(network.framework),
		enabled: reference !== undefined,
	});
	const fields = useQuery(
		typeFieldsQueryOptions(network.framework, types.data, reference?.type),
	).data?.fields;
	const step = reference?.step;
	const target =
		step === undefined
			? undefined
			: targetOf(fields?.find(({ name }) => name === step));
	const targetFields = useQuery(
		typeFieldsQueryOptions(network.framework, types.data, target),
	).data?.fields;

	if (reference === undefined) {
		return null;
	}
	const reading = readReference(reference, (type, attribute) => {
		const held =
			type === reference.type ? fields : type === target ? targetFields : [];
		return wordsOf(held?.find(({ name }) => name === attribute));
	});
	return (
		<section
			aria-label="At the cursor"
			className="grid gap-1 rounded-lg bg-muted/50 px-3 py-2 text-sm"
		>
			<p id={id}>{reading}</p>
		</section>
	);
}
