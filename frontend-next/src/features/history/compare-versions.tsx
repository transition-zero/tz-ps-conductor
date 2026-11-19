import { useLingui } from "@lingui/react/macro";
import { Link, linkOptions } from "@tanstack/react-router";
import type { NetworkVersion } from "@tz-ps-conductor/sdk/generated/model";
import { useId } from "react";
import {
	COMPARE_GRID,
	COMPARE_NAMES,
	COMPARE_VALUE,
} from "@/features/history/constants";
import type { Pair } from "@/features/history/utils";
import {
	type VersionHistoryPick,
	VersionHistoryToken,
} from "@/features/networks/version-history";
import { cn } from "@/lib/utils";
import { Card, CardHeader, CardTitle } from "@/ui/card";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/ui/empty";
import { Skeleton } from "@/ui/skeleton";

function Readout({
	project,
	name,
	pick,
	version,
	current,
	loading,
}: {
	project: string;
	name: string;
	pick: VersionHistoryPick;
	version: NetworkVersion | undefined;
	current: boolean;
	loading: boolean;
}) {
	const { t, i18n } = useLingui();
	const side = pick === "A" ? t`Base` : t`Compare`;
	const number = version && t`v${i18n.number(version.version_number)}`;
	return (
		<fieldset aria-label={side} className={COMPARE_VALUE}>
			<div className="mb-0.5 text-xs font-medium text-muted-foreground">
				{side}
			</div>
			<div className="flex h-6.5 min-w-0 items-center gap-2 text-sm">
				{loading ? (
					<Skeleton className="h-4 w-28 bg-foreground/8" />
				) : version === undefined ? (
					<span className="text-muted-foreground">{t`Not picked`}</span>
				) : (
					<>
						<VersionHistoryToken pick={pick} />
						<Link
							{...(current
								? linkOptions({
										to: "/projects/$project/networks/$name",
										params: { project, name },
									})
								: linkOptions({
										to: "/projects/$project/networks/$name/versions/$version",
										params: { project, name, version: version.version_id },
									}))}
							aria-label={t`Open ${name} ${number}`}
							className="flex min-w-0 items-center gap-1.5 font-medium text-brand underline-offset-4 hover:underline focus-visible:underline"
						>
							<span className="truncate font-normal">{name}</span>
							<span className="shrink-0 font-semibold tabular-nums">
								{number}
							</span>
						</Link>
					</>
				)}
			</div>
		</fieldset>
	);
}

export function CompareVersions({
	project,
	name,
	items,
	current,
	pair,
}: {
	project: string;
	name: string;
	items: readonly NetworkVersion[] | undefined;
	current: string | undefined;
	pair: Pair;
}) {
	const { t } = useLingui();
	const title = useId();
	const find = (id: string | null) =>
		items?.find((item) => item.version_id === id);
	const picked = pair.from !== null && pair.to !== null;
	return (
		<Card aria-labelledby={title} className="min-h-105 min-w-0 flex-1">
			<CardHeader className="h-14 justify-start gap-2 ps-4 pe-5">
				<CardTitle id={title} className="text-base">
					{t`Compare versions`}
				</CardTitle>
			</CardHeader>
			<div className={cn(COMPARE_GRID, "items-end border-b px-5 py-2")}>
				<span className={COMPARE_NAMES} />
				{(["A", "B"] as const).map((pick) => {
					const id = pick === "A" ? pair.from : pair.to;
					return (
						<Readout
							key={pick}
							project={project}
							name={name}
							pick={pick}
							version={find(id)}
							current={id === current}
							loading={items === undefined}
						/>
					);
				})}
			</div>
			{items !== undefined && !picked && (
				<Empty className="flex-none gap-1 py-16">
					<EmptyHeader className="gap-1">
						<EmptyTitle className="font-semibold">
							{items.length === 1
								? t`This network has one version`
								: t`Pick two versions to compare`}
						</EmptyTitle>
						<EmptyDescription>
							{items.length === 1
								? t`Save a change or solve it to compare.`
								: t`Click two versions in Version history on the left.`}
						</EmptyDescription>
					</EmptyHeader>
				</Empty>
			)}
		</Card>
	);
}
