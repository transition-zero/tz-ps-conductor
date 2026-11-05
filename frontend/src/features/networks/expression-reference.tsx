import {
	keepPreviousData,
	queryOptions,
	useQuery,
} from "@tanstack/react-query";
import { useMemo } from "react";
import { readReference, referenceAt } from "#/lib/expressions/reference";
import type { ExpressionMode } from "#/lib/expressions/syntax";
import { formatCount, formatNumber, plural } from "#/lib/format-number";
import type { DerivedValueCells } from "#/sdk/generated/model/derivedValueCells";
import type { ExpressionPreview } from "#/sdk/generated/model/expressionPreview";
import type { ExtendedFloat } from "#/sdk/generated/model/extendedFloat";
import type { Network } from "#/sdk/generated/model/network";
import {
	getPreviewNetworkExpressionMutationKey,
	previewNetworkExpression,
} from "#/sdk/generated/networks/networks";
import { getListFrameworkComponentTypesQueryOptions } from "#/sdk/generated/registry/registry";
import { useDebounced } from "./constraint-check";
import { targetOf, typeFieldsQueryOptions, wordsOf } from "./expression-fields";

/** The reference at the cursor, in words, and a preview of what it reads. */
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
	const previewed = useDebounced(reference?.text);
	const preview = useQuery({
		...expressionPreviewQueryOptions(network, mode, previewed ?? ""),
		enabled: previewed !== undefined,
	});
	const shown =
		previewed === reference?.text && !preview.isPlaceholderData
			? preview.data
			: undefined;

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
			{shown !== undefined && <Preview preview={shown} />}
		</section>
	);
}

const PREVIEW_LIMIT = 5;

function expressionPreviewQueryOptions(
	network: Network,
	mode: ExpressionMode,
	reference: string,
) {
	const { project, name } = network;
	return queryOptions({
		queryKey: [
			...getPreviewNetworkExpressionMutationKey(),
			project,
			name,
			network.version_id,
			mode,
			reference,
		],
		queryFn: ({ signal }) =>
			previewNetworkExpression(
				project,
				name,
				{ mode, reference, limit: PREVIEW_LIMIT },
				{ signal },
			),
		placeholderData: keepPreviousData,
	});
}

function Preview({ preview }: { preview: ExpressionPreview }) {
	if (preview.problem !== null) {
		return <p className="text-muted-foreground">{preview.problem.message}</p>;
	}
	const { matched, components, value, timesteps } = preview;
	if (matched === 0) {
		return <p className="text-muted-foreground">Matches nothing</p>;
	}
	const more = matched - components.length;
	return (
		<>
			<p className="text-muted-foreground">
				Matches {plural(matched, "component")}
			</p>
			{value === null ? (
				<p className="font-mono text-xs">
					{components.map(({ component }) => component).join(", ")}
					{more > 0 && ` and ${formatCount(more)} more`}
				</p>
			) : (
				<PreviewTable value={value} timesteps={timesteps} />
			)}
		</>
	);
}

function PreviewTable({
	value,
	timesteps,
}: {
	value: DerivedValueCells;
	timesteps: readonly string[];
}) {
	const overTime = value.dimensions.includes("time");
	const columns = overTime ? timesteps : ["Value"];
	return (
		<div className="overflow-x-auto">
			<table aria-label="Preview" className="whitespace-nowrap text-xs">
				<thead>
					<tr>
						<th className="pe-3 text-start font-medium">Component</th>
						{columns.map((column) => (
							<th key={column} className="pe-3 text-end font-medium">
								{column}
							</th>
						))}
					</tr>
				</thead>
				<tbody className="font-mono tabular-nums">
					{value.rows.map((row) => (
						<tr key={row.component ?? ""}>
							<th scope="row" className="pe-3 text-start font-normal">
								{row.component ?? "All"}
							</th>
							{(overTime ? (row.values ?? []) : [row.total]).map(
								(cell, index) => (
									<td key={columns[index]} className="pe-3 text-end">
										{formatCell(cell)}
									</td>
								),
							)}
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

const SPECIAL: Record<string, string> = {
	Infinity: "∞",
	"-Infinity": "−∞",
	NaN: "NaN",
};

function formatCell(cell: ExtendedFloat | null): string {
	if (cell === null) {
		return "—";
	}
	return typeof cell === "number"
		? formatNumber(cell)
		: (SPECIAL[cell] ?? cell);
}
