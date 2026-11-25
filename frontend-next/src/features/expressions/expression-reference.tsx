import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { callAt } from "@tz-ps-conductor/sdk/expressions/call-at";
import { signatureOf } from "@tz-ps-conductor/sdk/expressions/functions";
import {
	readReference,
	referenceAt,
} from "@tz-ps-conductor/sdk/expressions/reference";
import type { ExpressionMode } from "@tz-ps-conductor/sdk/expressions/syntax";
import type {
	ExpressionPreview,
	Network,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetFrameworkMeasuresQueryOptions,
	getListFrameworkComponentTypesQueryOptions,
} from "@tz-ps-conductor/sdk/generated/registry/registry";
import { Fragment, type ReactNode, useMemo } from "react";
import { componentTypeQueryOptions } from "@/features/components/utils";
import { measuresOf, targetOf, wordsOf } from "@/features/expressions/utils";
import { useDebounced } from "@/hooks/use-debounced";
import { cn } from "@/lib/utils";

const PREVIEW_DELAY_MS = 400;

/** How "Matches" reads a reference's preview; `queryKey` names whatever the read depends on but the reference. */
export interface ExpressionPreviewSource {
	queryKey: readonly unknown[];
	read: (reference: string, signal: AbortSignal) => Promise<ExpressionPreview>;
}

/**
 * "At the cursor", the reference or call the cursor is in, in words; and "Matches", what
 * that reference matches, while `preview` is given.
 */
export function ExpressionReference({
	network,
	mode,
	text,
	cursor,
	preview,
}: {
	network: Pick<Network, "framework">;
	mode: ExpressionMode;
	text: string;
	/** In UTF-16 units, as the textarea counts. */
	cursor: number;
	preview?: ExpressionPreviewSource;
}) {
	const { t } = useLingui();
	const { framework } = network;
	const reference = useMemo(
		() => referenceAt(text, cursor, mode),
		[text, cursor, mode],
	);
	const call = useMemo(() => callAt(text, cursor), [text, cursor]);
	const types = useQuery({
		...getListFrameworkComponentTypesQueryOptions(framework),
		enabled: reference !== undefined,
	}).data?.items;
	const tokenOf = (type: string | undefined) =>
		types?.find(({ component_type }) => component_type === type)?.url_token;
	const token = tokenOf(reference?.type);
	const fields = useQuery({
		...componentTypeQueryOptions(framework, token ?? ""),
		enabled: token !== undefined,
	}).data?.fields;
	const step = reference?.step;
	const target =
		step === undefined
			? undefined
			: targetOf(fields?.find(({ name }) => name === step));
	const targetToken = tokenOf(target);
	const targetFields = useQuery({
		...componentTypeQueryOptions(framework, targetToken ?? ""),
		enabled: targetToken !== undefined,
	}).data?.fields;
	const measures = measuresOf(
		useQuery({
			...getGetFrameworkMeasuresQueryOptions(framework),
			enabled: mode === "derived",
		}).data,
	);
	const findMeasure = (name: string) =>
		measures.find((measure) => measure.name === name);
	const signature =
		call === undefined
			? undefined
			: mode === "derived"
				? (findMeasure(call.name) ?? signatureOf(call.name))
				: signatureOf(call.name);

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
						const measure = findMeasure(name);
						return measure === undefined
							? undefined
							: {
									unit: measure.unit,
									overTime: measure.dimensions.includes("time"),
								};
					},
				);

	return (
		<div aria-live="polite" className="flex flex-col gap-3">
			{(reading !== undefined || signature !== undefined) && (
				<Panel label={t`At the cursor`}>
					{call !== undefined && signature !== undefined && (
						<div>
							<p className="font-mono text-xs">
								{call.name}(
								{signature.arguments.map((argument, index) => (
									<Fragment key={argument}>
										{index > 0 && ", "}
										<span
											aria-current={index === call.argument || undefined}
											className={cn(index === call.argument && "font-bold")}
										>
											{argument}
										</span>
									</Fragment>
								))}
								)
							</p>
							<p className="text-muted-foreground">{signature.description}</p>
						</div>
					)}
					{reference !== undefined && reading !== undefined && (
						<div>
							<p className="font-mono text-xs">{reference.text}</p>
							<p className="text-muted-foreground">{reading}</p>
						</div>
					)}
				</Panel>
			)}
			{reference !== undefined && preview !== undefined && (
				<Matches reference={reference.text} preview={preview} />
			)}
		</div>
	);
}

function Panel({ label, children }: { label: string; children: ReactNode }) {
	return (
		<section
			aria-label={label}
			className="flex flex-col gap-1.5 rounded-lg border bg-muted px-3 py-2.5 text-sm"
		>
			<h3 className="font-medium text-xs">{label}</h3>
			{children}
		</section>
	);
}

function Matches({
	reference,
	preview,
}: {
	reference: string;
	preview: ExpressionPreviewSource;
}) {
	const { t, i18n } = useLingui();
	const previewed = useDebounced(reference, PREVIEW_DELAY_MS);
	const read = useQuery({
		queryKey: [...preview.queryKey, previewed],
		queryFn: ({ signal }) => preview.read(previewed, signal),
		placeholderData: keepPreviousData,
	});
	const shown =
		previewed === reference && !read.isPlaceholderData ? read.data : undefined;
	let body: ReactNode = null;
	if (shown?.problem != null) {
		body = <p className="text-muted-foreground">{shown.problem.message}</p>;
	} else if (shown !== undefined && shown.matched === 0) {
		body = <p className="text-muted-foreground">{t`Matches nothing`}</p>;
	} else if (shown !== undefined) {
		const names = shown.components.map(({ component }) => component).join(", ");
		const more = shown.matched - shown.components.length;
		const count = i18n.number(more);
		body = (
			<p className="font-mono text-muted-foreground text-xs">
				{more > 0 ? t`${names} and ${count} more` : names}
			</p>
		);
	}
	const matched =
		shown === undefined || shown.problem != null || shown.matched === 0
			? undefined
			: t`${plural(shown.matched, { one: "# component", other: "# components" })}`;
	return (
		<section
			aria-label={t`Matches`}
			className="flex flex-col gap-1.5 rounded-lg border bg-muted px-3 py-2.5 text-sm"
		>
			<p className="flex flex-wrap items-baseline gap-x-1.5 text-xs">
				<span className="font-medium">{t`Matches`}</span>
				<span aria-hidden>·</span>
				<span className="font-mono">{reference}</span>
				{matched !== undefined && (
					<>
						<span aria-hidden>·</span>
						<span>{matched}</span>
					</>
				)}
			</p>
			{body}
		</section>
	);
}
