import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import {
	keepPreviousData,
	skipToken,
	type UseQueryResult,
	useQuery,
} from "@tanstack/react-query";
import {
	callAt,
	rollingSizeAt,
} from "@tz-ps-conductor/sdk/expressions/call-at";
import { signatureOf } from "@tz-ps-conductor/sdk/expressions/functions";
import { referenceAt } from "@tz-ps-conductor/sdk/expressions/reference";
import {
	type ExpressionMode,
	ROLLING,
} from "@tz-ps-conductor/sdk/expressions/syntax";
import type {
	ConstraintCheckProblem,
	ExpressionPreview,
	Network,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetFrameworkMeasuresQueryOptions,
	getListFrameworkComponentTypesQueryOptions,
} from "@tz-ps-conductor/sdk/generated/registry/registry";
import { Fragment, type ReactNode, useMemo } from "react";
import { stepHours } from "@/components/chart/time";
import { componentTypeQueryOptions } from "@/features/components/utils";
import { ExpressionProblemsFailure } from "@/features/expressions/expression-problems";
import { readingOf } from "@/features/expressions/reading";
import { measuresOf, targetOf, wordsOf } from "@/features/expressions/utils";
import { typeNoun, typeNounOne } from "@/features/networks/utils";
import { useDebounced } from "@/hooks/use-debounced";
import { problemOf } from "@/lib/errors";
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
	id,
	network,
	mode,
	text,
	cursor,
	preview,
	listed,
}: {
	/** Prefixes the ids of "At the cursor" and "Matches", which describe the box. */
	id: string;
	network: Pick<Network, "framework" | "timesteps">;
	mode: ExpressionMode;
	text: string;
	/** In UTF-16 units, as the textarea counts. */
	cursor: number;
	preview?: ExpressionPreviewSource;
	/** The problems listed under the box, which Matches does not repeat. */
	listed?: readonly ConstraintCheckProblem[];
}) {
	const { t, i18n } = useLingui();
	const { framework } = network;
	const reference = useMemo(
		() => referenceAt(text, cursor, mode),
		[text, cursor, mode],
	);
	const previewed = useDebounced(reference?.text, PREVIEW_DELAY_MS);
	// A preview's offsets count code points from the reference's start.
	const before =
		reference === undefined ? 0 : [...text.slice(0, reference.start)].length;
	const shifted = (offset: number | null) =>
		offset === null ? null : before + offset;
	// Mounted whatever the text holds, so an edit the parser refuses cancels nothing.
	const read = useQuery({
		queryKey: [...(preview?.queryKey ?? []), previewed],
		queryFn:
			preview === undefined || previewed === undefined
				? skipToken
				: ({ signal }) => preview.read(previewed, signal),
		enabled: previewed === reference?.text,
		placeholderData: keepPreviousData,
		retry: false,
	});
	const call = useMemo(() => callAt(text, cursor), [text, cursor]);
	// A window is a constraint's alone.
	const rolling = useMemo(
		() => (mode === "constraint" ? rollingSizeAt(text, cursor) : undefined),
		[text, cursor, mode],
	);
	const { timesteps } = network;
	const hours = useMemo(
		() => (timesteps === undefined ? undefined : stepHours(timesteps)),
		[timesteps],
	);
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
			: readingOf(
					i18n,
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
		<div className="flex flex-col gap-3 empty:hidden">
			{(reading !== undefined ||
				signature !== undefined ||
				rolling !== undefined) && (
				<Panel id={`${id}-cursor`} label={t`At the cursor`}>
					{rolling !== undefined && (
						<div>
							<p className="font-mono text-xs">
								{ROLLING}({rolling})
							</p>
							<p className="text-muted-foreground">
								{hours === undefined
									? plural(rolling, {
											one: "# timestep.",
											other: "# timesteps.",
										})
									: t`${plural(rolling, { one: "# timestep", other: "# timesteps" })} (${plural(Math.round(rolling * hours * 100) / 100, { one: "# hour", other: "# hours" })}).`}{" "}
								{t`A window starts at each timestep, and one that the last timestep cuts short has no row.`}
							</p>
						</div>
					)}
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
				<Matches
					id={`${id}-matches`}
					reference={reference.text}
					previewed={previewed}
					token={token}
					read={read}
					repeats={(problem) =>
						listed?.some(
							(held) =>
								held.message === problem.message &&
								held.position === shifted(problem.position) &&
								held.end === shifted(problem.end),
						) ?? false
					}
				/>
			)}
		</div>
	);
}

function Panel({
	id,
	label,
	children,
}: {
	id: string;
	label: string;
	children: ReactNode;
}) {
	return (
		<section
			aria-label={label}
			className="flex flex-col gap-1.5 rounded-lg border bg-muted px-3 py-2.5 text-foreground text-sm"
		>
			<h3 className="font-medium text-xs">{label}</h3>
			<div id={id} className="flex flex-col gap-1.5">
				{children}
			</div>
		</section>
	);
}

function Matches({
	id,
	reference,
	previewed,
	token,
	read,
	repeats,
}: {
	id: string;
	reference: string;
	/** The reference once the cursor has settled on it. */
	previewed: string | undefined;
	/** The url token of the reference's type, which names its components. */
	token: string | undefined;
	read: UseQueryResult<ExpressionPreview>;
	/** Whether the preview's problem is one already listed under the box. */
	repeats: (problem: ConstraintCheckProblem) => boolean;
}) {
	const { t } = useLingui();
	const shown =
		previewed === reference && !read.isPlaceholderData ? read.data : undefined;
	let body: ReactNode = null;
	if (previewed === reference && read.isError) {
		const problem = problemOf(read.error);
		body = (
			<ExpressionProblemsFailure detail={problem?.detail ?? problem?.title} />
		);
	} else if (shown?.problem != null) {
		body = repeats(shown.problem) ? null : (
			<p className="text-muted-foreground">{shown.problem.message}</p>
		);
	} else if (shown !== undefined && shown.matched === 0) {
		body = <p className="text-muted-foreground">{t`Matches nothing`}</p>;
	} else if (shown !== undefined) {
		const names = shown.components.map(({ component }) => component).join(", ");
		const more = shown.matched - shown.components.length;
		body = (
			<p className="font-mono text-muted-foreground text-xs">
				{more > 0
					? plural(more, {
							one: `${names} and # more`,
							other: `${names} and # more`,
						})
					: names}
			</p>
		);
	}
	const one =
		(token && typeNounOne(token)) ??
		t({
			message: "component",
			context: "a single component of an unknown type, inside a sentence",
		});
	const many =
		token === undefined
			? t({
					message: "components",
					context: "components of an unknown type, inside a sentence",
				})
			: typeNoun(token);
	const matched =
		shown === undefined || shown.problem != null || shown.matched === 0
			? undefined
			: plural(shown.matched, { one: `# ${one}`, other: `# ${many}` });
	return (
		<section
			aria-label={t`Matches`}
			className="rounded-lg border bg-muted px-3 py-2.5 text-foreground text-sm"
		>
			<div id={id} className="flex flex-col gap-1.5">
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
			</div>
		</section>
	);
}
