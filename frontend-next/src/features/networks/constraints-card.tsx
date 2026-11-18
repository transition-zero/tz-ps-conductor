import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link, type LinkOptions, linkOptions } from "@tanstack/react-router";
import { getListComponentsQueryOptions } from "@tz-ps-composer/sdk/generated/components/components";
import type {
	ComponentBody,
	Constraint,
	Network,
} from "@tz-ps-composer/sdk/generated/model";
import { getListFrameworkComponentTypesQueryOptions } from "@tz-ps-composer/sdk/generated/registry/registry";
import type { ReactNode } from "react";
import { ReadFailed } from "@/features/networks/read-failed";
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
const GLOBAL = "global_constraints";

function tableLink(project: string, name: string, version?: string) {
	return version === undefined
		? linkOptions({
				to: "/projects/$project/networks/$name/components/$type",
				params: { project, name, type: GLOBAL },
			})
		: linkOptions({
				to: "/projects/$project/networks/$name/versions/$version/components/$type",
				params: { project, name, version, type: GLOBAL },
			});
}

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

function CustomRows({ constraints }: { constraints: Constraint[] }) {
	const { t, i18n } = useLingui();
	return (
		<>
			<ul aria-label={t`Custom`} className={LIST}>
				{constraints.slice(0, SHOWN).map((constraint) => (
					<li
						key={constraint.name}
						className="flex min-w-0 flex-col gap-0.5 px-3 py-2.5"
					>
						<span className="truncate font-medium text-foreground">
							{constraint.name}
						</span>
						<span className="truncate font-mono text-xs text-foreground-secondary">
							{constraint.expression}
						</span>
					</li>
				))}
			</ul>
			{constraints.length > SHOWN && (
				<p className="px-3 text-sm text-muted-foreground">
					{t`${i18n.number(constraints.length - SHOWN)} more`}
				</p>
			)}
		</>
	);
}

function GlobalRow({
	constraint,
	link,
}: {
	constraint: ComponentBody;
	link: LinkOptions;
}) {
	const { i18n } = useLingui();
	const type = text(constraint.type);
	const constant = Number(constraint.constant ?? 0);
	return (
		<li>
			<Link
				{...link}
				className="group flex items-center gap-3 px-3 py-2.5 transition-colors hover:bg-foreground/5"
			>
				<span className="flex min-w-0 flex-1 flex-col gap-0.5">
					<span className="flex min-w-0 items-center gap-2">
						<span className="truncate font-medium text-foreground">
							{constraint.name}
						</span>
						{type && <Badge variant="outline">{type}</Badge>}
					</span>
					<span className="truncate text-foreground-secondary tabular-nums">
						{`${text(constraint.carrier_attribute) ?? "—"} ${text(constraint.sense) ?? ""} ${i18n.number(constant)}`}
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
	link,
}: {
	items: ComponentBody[];
	total: number;
	link: LinkOptions;
}) {
	const { t, i18n } = useLingui();
	return (
		<ul aria-label={t`Global`} className={LIST}>
			{items.map((constraint) => (
				<GlobalRow key={constraint.name} constraint={constraint} link={link} />
			))}
			{total > SHOWN && (
				<li>
					<Link
						{...link}
						className="group flex items-center gap-1 px-3 py-2 font-medium text-foreground-secondary hover:text-foreground"
					>
						{t`All ${i18n.number(total)} constraints`}
						<ArrowRight className="ms-auto size-3.5 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />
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
	const declared =
		types.data?.items.some((type) => type.url_token === GLOBAL) ??
		(types.isError ? false : undefined);
	const globals = useQuery({
		...getListComponentsQueryOptions(project, name, GLOBAL, {
			limit: SHOWN,
			...(version === undefined ? {} : { version }),
		}),
		enabled: declared === true,
	});
	const custom = network.constraints ?? [];
	const link = tableLink(project, name, version);
	const failed = declared === true && globals.isError;
	const pending =
		declared === undefined ||
		(declared && !failed && globals.data === undefined);
	const noGlobal = declared === false || globals.data?.total === 0;

	let globalBody: ReactNode = null;
	if (failed)
		globalBody = (
			<ReadFailed
				error={globals.error}
				onRetry={() => void globals.refetch()}
			/>
		);
	else if (pending)
		globalBody = (
			<div
				role="status"
				aria-label={t`Loading global constraints`}
				className="flex flex-col gap-3 rounded-lg bg-background px-3 py-3"
			>
				<Skeleton className="h-4 w-40 bg-foreground/8" />
				<Skeleton className="h-4 w-56 bg-foreground/8" />
			</div>
		);
	else if (globals.data !== undefined && globals.data.total > 0)
		globalBody = (
			<GlobalRows
				items={globals.data.items}
				total={globals.data.total}
				link={link}
			/>
		);
	else if (declared)
		globalBody = (
			<p className="text-sm text-muted-foreground">{t`No global constraints.`}</p>
		);

	return (
		<Card>
			<CardHeader>
				<CardTitle>{t`Constraints`}</CardTitle>
				{declared && (
					<CardAction>
						<Link
							{...link}
							className="inline-flex items-center gap-1 text-sm font-medium whitespace-nowrap text-brand underline-offset-4 hover:underline"
						>
							{t`Open table`}
							<ArrowRight className="size-3.5" />
						</Link>
					</CardAction>
				)}
			</CardHeader>
			<CardContent className="flex flex-col gap-4">
				{custom.length === 0 && pending ? (
					globalBody
				) : custom.length === 0 && noGlobal ? (
					<p className="text-sm text-muted-foreground">{t`No constraints.`}</p>
				) : (
					<>
						<Section label={t`Custom`}>
							{custom.length > 0 ? (
								<CustomRows constraints={custom} />
							) : (
								<p className="text-sm text-muted-foreground">
									{t`No custom constraints.`}
								</p>
							)}
						</Section>
						{globalBody !== null && (
							<Section label={t`Global`}>{globalBody}</Section>
						)}
					</>
				)}
			</CardContent>
		</Card>
	);
}
