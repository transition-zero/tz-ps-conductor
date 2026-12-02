import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link, type LinkOptions, notFound } from "@tanstack/react-router";
import { getListComponentsQueryOptions } from "@tz-ps-conductor/sdk/generated/components/components";
import type {
	ComponentBody,
	Constraint,
	Network,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetFrameworkComponentTypeQueryOptions,
	getGetFrameworkQueryOptions,
	getListFrameworkComponentTypesQueryOptions,
} from "@tz-ps-conductor/sdk/generated/registry/registry";
import type { ReactNode } from "react";
import {
	CUSTOM_CONSTRAINTS,
	GLOBAL_CONSTRAINTS,
} from "@/features/constraints/constants";
import { useSaveVersion } from "@/features/drafts/use-save-version";
import { FieldHelp } from "@/features/forms/field-help";
import { ReadFailed } from "@/features/networks/read-failed";
import {
	type FieldDefaults,
	fieldValue,
	typeDefaults,
} from "@/features/networks/utils";
import { componentTypeLink } from "@/features/shell/tab-links";
import { isApiNotFound, problemOf } from "@/lib/errors";
import { Badge } from "@/ui/badge";
import {
	Card,
	CardAction,
	CardContent,
	CardHeader,
	CardTitle,
} from "@/ui/card";
import { ArrowRight, ChevronRight } from "@/ui/icons";
import { Skeleton } from "@/ui/skeleton";

const SHOWN = 5;

function text(value: unknown) {
	return typeof value === "string" && value !== "" ? value : null;
}

function Section({ label, children }: { label: string; children: ReactNode }) {
	return (
		<div className="flex flex-col gap-1.5">
			<h3 className="text-xs font-medium text-muted-foreground">{label}</h3>
			{children}
		</div>
	);
}

const LIST =
	"flex flex-col divide-y overflow-hidden rounded-lg bg-background text-sm";

function CustomRows({
	constraints,
	project,
	name,
	version,
}: {
	constraints: Constraint[];
	project: string;
	name: string;
	version?: string;
}) {
	const { t, i18n } = useLingui();
	const link = componentTypeLink(
		project,
		name,
		version ?? null,
		CUSTOM_CONSTRAINTS,
	);
	return (
		<ul
			aria-label={t({ message: "Custom", context: "constraints" })}
			className={LIST}
		>
			{constraints.slice(0, SHOWN).map((constraint) => (
				<li
					key={constraint.name}
					className="group flex items-center gap-1 pe-3 transition-colors hover:bg-foreground/5"
				>
					<Link
						{...link}
						onClick={(event) => {
							// A click that opens elsewhere would leave the target for a later visit.
							if (
								event.button !== 0 ||
								event.metaKey ||
								event.ctrlKey ||
								event.shiftKey ||
								event.altKey
							)
								return;
							useSaveVersion.getState().goTo({
								project,
								name,
								version,
								type: CUSTOM_CONSTRAINTS,
								key: constraint.name,
								field: "name",
							});
						}}
						className="flex min-w-0 flex-1 items-center gap-3 py-2.5 ps-3"
					>
						<span className="min-w-0 flex-1 font-medium wrap-anywhere text-foreground">
							{constraint.name}
						</span>
						<ChevronRight className="size-3.5 shrink-0 text-foreground-faint opacity-0 transition-opacity group-hover:opacity-100" />
					</Link>
					<FieldHelp label={constraint.name}>
						<code className="font-mono text-xs whitespace-pre-wrap">
							{constraint.expression}
						</code>
					</FieldHelp>
				</li>
			))}
			{constraints.length > SHOWN && (
				<li>
					<Link
						{...link}
						className="flex items-center gap-1 px-3 py-2 font-medium text-foreground-secondary hover:text-foreground"
					>
						{t`${i18n.number(constraints.length - SHOWN)} more`}
						<ArrowRight className="size-3.5" />
					</Link>
				</li>
			)}
		</ul>
	);
}

function GlobalRow({
	constraint,
	defaults,
	link,
}: {
	constraint: ComponentBody;
	defaults: FieldDefaults;
	link: LinkOptions;
}) {
	const { i18n } = useLingui();
	const value = (key: string) => text(constraint[key]) ?? text(defaults[key]);
	const type = value("type");
	const raw = fieldValue(constraint, defaults, "constant");
	const constant =
		typeof raw === "number" || (typeof raw === "string" && raw.trim() !== "")
			? Number(raw)
			: Number.NaN;
	const words = [
		value("carrier_attribute") ?? "—",
		value("sense"),
		Number.isFinite(constant)
			? i18n.number(constant, { maximumSignificantDigits: 15 })
			: (text(raw) ?? "—"),
	]
		.filter((word) => word !== null)
		.join(" ");
	return (
		<li>
			<Link
				{...link}
				className="group flex items-center gap-3 px-3 py-2.5 transition-colors hover:bg-foreground/5"
			>
				<span className="flex min-w-0 flex-1 flex-col gap-0.5">
					<span className="flex min-w-0 items-center gap-2">
						<span className="font-medium wrap-anywhere text-foreground">
							{constraint.name}
						</span>
						{type && <Badge variant="outline">{type}</Badge>}
					</span>
					<span className="truncate text-foreground-secondary tabular-nums">
						{words}
					</span>
				</span>
				<ChevronRight className="size-3.5 shrink-0 text-foreground-faint opacity-0 transition-opacity group-hover:opacity-100" />
			</Link>
		</li>
	);
}

function GlobalRows({
	items,
	total,
	defaults,
	link,
}: {
	items: ComponentBody[];
	total: number;
	defaults: FieldDefaults;
	link: LinkOptions;
}) {
	const { t, i18n } = useLingui();
	return (
		<ul
			aria-label={t({ message: "Global", context: "constraints" })}
			className={LIST}
		>
			{items.map((constraint) => (
				<GlobalRow
					key={constraint.name}
					constraint={constraint}
					defaults={defaults}
					link={link}
				/>
			))}
			{total > SHOWN && (
				<li>
					<Link
						{...link}
						className="flex items-center gap-1 px-3 py-2 font-medium text-foreground-secondary hover:text-foreground"
					>
						{t`All ${i18n.number(total)}`}
						<ArrowRight className="size-3.5" />
					</Link>
				</li>
			)}
		</ul>
	);
}

export function ConstraintsCard({
	network,
	version,
}: {
	network: Network;
	version?: string;
}) {
	const { t } = useLingui();
	const { project, name } = network;
	const types = useQuery(
		getListFrameworkComponentTypesQueryOptions(network.framework),
	);
	const framework = useQuery(getGetFrameworkQueryOptions(network.framework));
	const declared = types.data?.items.some(
		(type) => type.url_token === GLOBAL_CONSTRAINTS,
	);
	const typesFailed = types.isError && declared === undefined;
	const globals = useQuery({
		...getListComponentsQueryOptions(project, name, GLOBAL_CONSTRAINTS, {
			limit: SHOWN,
			...(version === undefined ? {} : { version }),
		}),
		enabled: declared === true,
	});
	const description = useQuery({
		...getGetFrameworkComponentTypeQueryOptions(
			network.framework,
			GLOBAL_CONSTRAINTS,
		),
		enabled: declared === true,
	});
	if (
		isApiNotFound(globals.error) &&
		problemOf(globals.error)?.type === "/problems/network-not-found"
	)
		throw notFound();
	const takesCustom = framework.data?.supports_constraints;
	const custom = takesCustom === true ? (network.constraints ?? []) : [];
	const customFailed = takesCustom === undefined && framework.isError;
	const customPending = takesCustom === undefined && !customFailed;
	const noCustom = takesCustom !== undefined && custom.length === 0;
	const link = componentTypeLink(
		project,
		name,
		version ?? null,
		GLOBAL_CONSTRAINTS,
	);
	// Held back until the framework says whether it takes custom constraints, so the
	// link does not first lead to the global table.
	const tableLink = takesCustom
		? componentTypeLink(project, name, version ?? null, CUSTOM_CONSTRAINTS)
		: declared && (takesCustom === false || customFailed)
			? link
			: undefined;
	const failed =
		typesFailed ||
		(declared === true && (globals.isError || description.isError));
	const pending =
		!failed &&
		(declared === undefined ||
			(declared &&
				(globals.data === undefined || description.data === undefined)));
	const noGlobal = !failed && (declared === false || globals.data?.total === 0);
	const defaults = typeDefaults(description.data);
	const skeleton = (label: string) => (
		<div
			role="status"
			aria-label={label}
			className="flex flex-col gap-3 rounded-lg bg-background px-3 py-3"
		>
			<Skeleton className="h-4 w-40 bg-foreground/8" />
			<Skeleton className="h-4 w-56 bg-foreground/8" />
		</div>
	);

	let globalBody: ReactNode = null;
	if (failed)
		globalBody = (
			<ReadFailed
				error={
					typesFailed
						? types.error
						: globals.isError
							? globals.error
							: description.error
				}
				onRetry={() => {
					if (typesFailed) void types.refetch();
					if (globals.isError) void globals.refetch();
					if (description.isError) void description.refetch();
				}}
			/>
		);
	else if (pending) globalBody = skeleton(t`Loading global constraints`);
	else if (globals.data !== undefined && globals.data.total > 0)
		globalBody = (
			<GlobalRows
				items={globals.data.items}
				total={globals.data.total}
				defaults={defaults}
				link={link}
			/>
		);
	else
		globalBody = (
			<p className="text-sm text-muted-foreground">{t`No global constraints.`}</p>
		);

	let customBody: ReactNode = null;
	if (customFailed)
		customBody = (
			<ReadFailed
				error={framework.error}
				onRetry={() => void framework.refetch()}
			/>
		);
	else if (customPending) customBody = skeleton(t`Loading custom constraints`);
	else if (custom.length > 0)
		customBody = (
			<CustomRows
				constraints={custom}
				project={project}
				name={name}
				version={version}
			/>
		);
	else if (takesCustom)
		customBody = (
			<p className="text-sm text-muted-foreground">
				{t`No custom constraints.`}
			</p>
		);

	return (
		<Card>
			<CardHeader>
				<CardTitle>{t`Constraints`}</CardTitle>
				{tableLink !== undefined && (
					<CardAction>
						<Link
							{...tableLink}
							className="inline-flex items-center gap-1 text-sm font-medium whitespace-nowrap text-brand underline-offset-4 hover:underline"
						>
							{t`Open table`}
							<ArrowRight className="size-3.5" />
						</Link>
					</CardAction>
				)}
			</CardHeader>
			<CardContent className="flex flex-col gap-4">
				{pending && (customPending || noCustom) ? (
					skeleton(t`Loading constraints`)
				) : noCustom && noGlobal ? (
					<p className="text-sm text-muted-foreground">{t`No constraints.`}</p>
				) : (
					<>
						{customBody !== null && (
							<Section label={t({ message: "Custom", context: "constraints" })}>
								{customBody}
							</Section>
						)}
						{declared === undefined && !failed
							? skeleton(t`Loading global constraints`)
							: (declared || failed) && (
									<Section
										label={t({ message: "Global", context: "constraints" })}
									>
										{globalBody}
									</Section>
								)}
					</>
				)}
			</CardContent>
		</Card>
	);
}
