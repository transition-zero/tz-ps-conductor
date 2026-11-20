import {
	keepPreviousData,
	queryOptions,
	useQuery,
} from "@tanstack/react-query";
import { callAt } from "@tz-ps-conductor/sdk/expressions/call-at";
import { signatureOf } from "@tz-ps-conductor/sdk/expressions/functions";
import {
	readReference,
	referenceAt,
} from "@tz-ps-conductor/sdk/expressions/reference";
import type { ExpressionMode } from "@tz-ps-conductor/sdk/expressions/syntax";
import type { DerivedValueCells } from "@tz-ps-conductor/sdk/generated/model/derivedValueCells";
import type { ExpressionPreview } from "@tz-ps-conductor/sdk/generated/model/expressionPreview";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import {
	getPreviewNetworkExpressionMutationKey,
	previewNetworkExpression,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	getGetFrameworkMeasuresQueryOptions,
	getListFrameworkComponentTypesQueryOptions,
} from "@tz-ps-conductor/sdk/generated/registry/registry";
import { Fragment, useMemo } from "react";
import { CellsTable, formatCell } from "#/features/runs/cells";
import { formatCount, plural } from "#/lib/format-number";
import { useDebounced } from "./constraint-check";
import { targetOf, typeFieldsQueryOptions, wordsOf } from "./expression-fields";
import type { Located } from "./expression-problems";
import { findMeasure } from "./measures";

/** The reference at the cursor, in words, and a preview of what it reads. */
export function ExpressionReference({
	network,
	mode,
	text,
	cursor,
	id,
	problem,
}: {
	network: Network;
	mode: ExpressionMode;
	text: string;
	/** In UTF-16 units, as the textarea counts. */
	cursor: number;
	/** For the textarea's `aria-describedby`. */
	id: string;
	/** The problem the cursor is in, announced as it changes. */
	problem?: Located;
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
	const call = useMemo(() => callAt(text, cursor), [text, cursor]);
	const measures = useQuery({
		...getGetFrameworkMeasuresQueryOptions(network.framework),
		enabled:
			reference?.measure !== undefined ||
			(mode === "derived" && call !== undefined),
	}).data;
	const measure =
		mode === "derived" && call !== undefined
			? findMeasure(measures, call.name)
			: undefined;
	const signature = measure ?? (call && signatureOf(call.name));
	const previewed = useDebounced(reference?.text);
	const preview = useQuery({
		...expressionPreviewQueryOptions(network, mode, previewed ?? ""),
		enabled: previewed !== undefined,
	});
	const shown =
		previewed === reference?.text && !preview.isPlaceholderData
			? preview.data
			: undefined;

	const reading =
		reference === undefined
			? undefined
			: readReference(
					reference,
					(type, attribute) => {
						const held =
							type === reference.type
								? fields
								: type === target
									? targetFields
									: [];
						return wordsOf(held?.find(({ name }) => name === attribute));
					},
					(name) => {
						const measure = findMeasure(measures, name);
						return measure === undefined
							? undefined
							: {
									unit: measure.unit,
									overTime: measure.dimensions.includes("time"),
								};
					},
				);
	return (
		<div aria-live="polite">
			{(reading !== undefined ||
				problem !== undefined ||
				signature !== undefined) && (
				<section
					aria-label="At the cursor"
					className="grid gap-1 rounded-lg bg-muted/50 px-3 py-2 text-sm"
				>
					{problem !== undefined && (
						<p
							data-severity={problem.severity}
							className={
								problem.severity === "error"
									? "text-destructive"
									: "text-warning"
							}
						>
							{problem.message}
						</p>
					)}
					{call !== undefined && signature != null && (
						<Signature
							name={call.name}
							arguments={signature.arguments}
							current={call.argument}
							description={signature.description}
						/>
					)}
					{reading !== undefined && <p id={id}>{reading}</p>}
					{shown !== undefined && <Preview preview={shown} />}
				</section>
			)}
		</div>
	);
}

function Signature({
	name,
	arguments: names,
	current,
	description,
}: {
	name: string;
	arguments: readonly string[];
	current: number;
	description: string;
}) {
	return (
		<div>
			<p className="font-mono">
				{name}(
				{names.map((one, index) => (
					<Fragment key={one}>
						{index > 0 && ", "}
						<span
							aria-current={index === current || undefined}
							className={index === current ? "font-bold" : undefined}
						>
							{one}
						</span>
					</Fragment>
				))}
				)
			</p>
			<p className="text-muted-foreground">{description}</p>
		</div>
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
		<CellsTable
			label="Preview"
			corner="Component"
			columns={columns.map((column) => ({ key: column, header: column }))}
			rows={value.rows.map((row) => ({
				key: row.component ?? "",
				head: row.component ?? "All",
				cells: (overTime ? (row.values ?? []) : [row.total]).map((cell) =>
					formatCell(cell),
				),
			}))}
		/>
	);
}
