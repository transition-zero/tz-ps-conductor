import { Menu } from "@base-ui/react/menu";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { NetworkVersion } from "@tz-ps-composer/sdk/generated/model";
import {
	getGetNetworkQueryOptions,
	getGetNetworkVersionQueryOptions,
	getListNetworksQueryOptions,
	getListNetworkVersionsQueryOptions,
} from "@tz-ps-composer/sdk/generated/networks/networks";
import { getListProjectsQueryOptions } from "@tz-ps-composer/sdk/generated/projects/projects";
import { type ReactElement, type ReactNode, useState } from "react";
import { cn } from "@/lib/utils";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import {
	CheckIcon,
	ChevronDownIcon,
	CopyIcon,
	FolderOpenIcon,
	FoldersIcon,
	HistoryIcon,
	LockIcon,
	type LucideIcon,
	SearchIcon,
} from "@/ui/icons";
import { ScrollArea } from "@/ui/scroll-area";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";
import { useKeepsHistory } from "./keeps-history";
import { useReadOnlyVersion } from "./read-only-version";

type FooterItem = {
	label: string;
	Icon: LucideIcon;
	// null draws the item disabled, as coming soon.
	link: ReactElement | null;
};

function Switcher({
	trigger,
	label,
	className,
	search,
	query,
	groups,
	footer,
}: {
	trigger: ReactNode;
	label: string;
	className?: string;
	search?: string;
	// Given, the caller filters its own items and the menu filters none.
	query?: { value: string; onValueChange: (value: string) => void };
	groups: { label: string; items: ReactNode }[];
	footer: FooterItem[];
}) {
	const { t } = useLingui();
	const kept = footer.map(({ label }) => label);
	return (
		<Menu.FilterProvider
			{...(query
				? { ...query, filter: null }
				: {
						filter: (text: string, value: string) =>
							kept.includes(text) ||
							text.toLowerCase().includes(value.trim().toLowerCase()),
					})}
		>
			<DropdownMenu>
				<DropdownMenuTrigger
					aria-label={label}
					className={cn(
						"flex h-8 min-w-0 items-center gap-1.5 rounded-md ps-1.5 pe-1 text-foreground-secondary transition-colors hover:bg-accent hover:text-foreground aria-expanded:bg-accent aria-expanded:text-foreground",
						className,
					)}
				>
					{trigger}
				</DropdownMenuTrigger>
				<DropdownMenuContent className="flex w-80 flex-col rounded-menu border-0 p-2 shadow-menu">
					{search !== undefined && (
						<div className="flex h-10 shrink-0 items-center gap-2 rounded-md bg-background px-3">
							<SearchIcon className="size-4 text-foreground-secondary" />
							<Menu.Input
								placeholder={search}
								aria-label={search}
								className="h-full flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
							/>
						</div>
					)}
					<Menu.List className="mt-1.5 flex min-h-0 flex-col">
						{groups.length > 0 && (
							<>
								<ScrollArea className="-mx-2 flex max-h-96 min-h-0 flex-col">
									<div className="px-2">
										{groups.map((group, index) => (
											<DropdownMenuGroup key={group.label}>
												<DropdownMenuLabel
													className={cn(
														"px-3 pb-1.5",
														index === 0 ? "pt-2" : "pt-4",
													)}
												>
													{group.label}
												</DropdownMenuLabel>
												{group.items}
											</DropdownMenuGroup>
										))}
									</div>
								</ScrollArea>
								<DropdownMenuSeparator className="-mx-2 my-1.5" />
							</>
						)}
						<div className="shrink-0">
							{footer.map(({ label, Icon, link }) =>
								link ? (
									<DropdownMenuItem
										key={label}
										label={label}
										className="h-10 gap-3 rounded-menu-row px-3 font-medium"
										render={link}
									>
										<Icon />
										<span className="truncate">{label}</span>
									</DropdownMenuItem>
								) : (
									<Tooltip key={label}>
										<TooltipTrigger render={<div />}>
											<DropdownMenuItem
												label={label}
												disabled
												className="h-10 gap-3 rounded-menu-row px-3 font-medium"
											>
												<Icon />
												<span className="truncate">{label}</span>
											</DropdownMenuItem>
										</TooltipTrigger>
										<TooltipContent>{t`Coming soon`}</TooltipContent>
									</Tooltip>
								),
							)}
						</div>
					</Menu.List>
				</DropdownMenuContent>
			</DropdownMenu>
		</Menu.FilterProvider>
	);
}

function Slash() {
	return (
		<span
			aria-hidden
			className="-me-0.5 shrink-0 text-xl font-extralight text-border-strong select-none"
		>
			/
		</span>
	);
}

function ProjectItems({ project }: { project: string }) {
	const { data } = useQuery(getListProjectsQueryOptions({ limit: 200 }));
	return data?.items.map(({ name }) => (
		<DropdownMenuItem
			key={name}
			className="h-10 gap-3 rounded-menu-row px-3 font-medium"
			render={<Link to="/projects/$project" params={{ project: name }} />}
		>
			<span className="min-w-0 flex-1 truncate">{name}</span>
			{name === project && <CheckIcon />}
		</DropdownMenuItem>
	));
}

export function ProjectCrumb({
	project,
	inNetwork,
}: {
	project: string;
	inNetwork: boolean;
}) {
	const { t } = useLingui();
	return (
		<>
			<Switcher
				label={t`Project ${project}, switch project`}
				className="ms-1"
				trigger={
					// A narrow bar keeps only the folder icon.
					<span title={project} className="flex min-w-0 items-center gap-1.5">
						<FolderOpenIcon
							className="hidden size-4 shrink-0 @max-2xl:block"
							strokeWidth={1.75}
						/>
						<span className="truncate @max-2xl:hidden">{project}</span>
						<ChevronDownIcon className="size-4 shrink-0 @max-2xl:hidden" />
					</span>
				}
				search={t`Search projects`}
				groups={[
					{ label: t`Projects`, items: <ProjectItems project={project} /> },
				]}
				footer={[
					...(inNetwork
						? [
								{
									label: t`Open ${project}`,
									Icon: FolderOpenIcon,
									link: <Link to="/projects/$project" params={{ project }} />,
								},
							]
						: []),
					{
						label: t`All projects`,
						Icon: FoldersIcon,
						link: <Link to="/projects" />,
					},
				]}
			/>
			{inNetwork && <Slash />}
		</>
	);
}

function NetworkItems({ project, name }: { project: string; name: string }) {
	const { data } = useQuery(getListNetworksQueryOptions(project));
	return data?.items.map((network) => (
		<DropdownMenuItem
			key={network.name}
			className="h-10 gap-3 rounded-menu-row px-3 font-medium"
			render={
				<Link
					to="/projects/$project/networks/$name"
					params={{ project, name: network.name }}
				/>
			}
		>
			<span className="min-w-0 flex-1 truncate">{network.name}</span>
			{network.name === name && <CheckIcon />}
		</DropdownMenuItem>
	));
}

export function NetworkCrumb({
	project,
	name,
}: {
	project: string;
	name: string;
}) {
	const { t } = useLingui();
	return (
		<>
			<Switcher
				label={t`Network ${name}, switch network`}
				trigger={
					<>
						<span className="truncate text-foreground">{name}</span>
						<ChevronDownIcon className="size-4 shrink-0" />
					</>
				}
				search={t`Search networks`}
				groups={[
					{
						label: t`Networks in this project`,
						items: <NetworkItems project={project} name={name} />,
					},
				]}
				footer={[
					{
						label: t`All networks in this project`,
						Icon: FolderOpenIcon,
						link: <Link to="/projects/$project" params={{ project }} />,
					},
				]}
			/>
			<Slash />
		</>
	);
}

function VersionItem({
	version,
	link,
	mark,
}: {
	version: NetworkVersion;
	link: ReactElement;
	mark?: ReactNode;
}) {
	const { t, i18n } = useLingui();
	return (
		<DropdownMenuItem
			className="h-10 gap-3 rounded-menu-row px-3 font-medium"
			render={link}
		>
			<span className="w-7 shrink-0 text-xs font-medium text-foreground-secondary tabular-nums">
				{t`v${i18n.number(version.version_number)}`}
			</span>
			<span className="min-w-0 flex-1 truncate">{version.title}</span>
			{mark}
		</DropdownMenuItem>
	);
}

export function VersionBadge({
	project,
	name,
}: {
	project: string;
	name: string;
}) {
	const { t, i18n } = useLingui();
	const readOnly = useReadOnlyVersion();
	const keepsHistory = useKeepsHistory();
	const [query, setQuery] = useState("");
	const network = useQuery(getGetNetworkQueryOptions(project, name));
	const currentId = network.data?.version_id;
	const current = useQuery({
		...getGetNetworkVersionQueryOptions(project, name, currentId ?? ""),
		enabled: readOnly === null && currentId !== undefined,
	});
	const versions = useQuery({
		...getListNetworkVersionsQueryOptions(project, name),
		enabled: keepsHistory,
	});
	const number = readOnly?.version_number ?? current.data?.version_number;
	const locked = readOnly !== null && keepsHistory;
	if (number === undefined) return null;

	const items = keepsHistory ? (versions.data?.items ?? []) : [];
	const latest = items.find(({ version_id }) => version_id === currentId);
	const filter = query.trim().toLowerCase();
	const recent = items
		.filter(
			(version) =>
				version !== latest &&
				`v${version.version_number} ${version.title}`
					.toLowerCase()
					.includes(filter),
		)
		.slice(-8)
		.reverse();
	const groups = [
		latest && {
			label: t`Current version`,
			items: (
				<VersionItem
					version={latest}
					link={
						<Link
							to="/projects/$project/networks/$name"
							params={{ project, name }}
						/>
					}
					mark={readOnly === null && <CheckIcon />}
				/>
			),
		},
		recent.length > 0 && {
			label: t`Recent`,
			items: recent.map((version) => (
				<VersionItem
					key={version.version_id}
					version={version}
					link={
						<Link
							to="/projects/$project/networks/$name/versions/$version"
							params={{ project, name, version: version.version_id }}
						/>
					}
					mark={
						version.version_id === readOnly?.version_id && (
							<span className="text-xs text-muted-foreground">{t`viewing`}</span>
						)
					}
				/>
			)),
		},
	].filter((group) => group !== undefined && group !== false);

	return (
		<Switcher
			label={t`Version ${i18n.number(number)}, open versions`}
			className="ms-1.5 h-7 shrink-0 bg-foreground/[4.5%] ps-2.5 pe-2 font-medium text-foreground hover:bg-foreground/[9%] aria-expanded:bg-foreground/[9%]"
			trigger={
				<>
					{locked && <LockIcon className="size-3.5 shrink-0" />}
					<span>
						{locked
							? t`V${i18n.number(number)} · Read-only`
							: t`V${i18n.number(number)}`}
					</span>
					<ChevronDownIcon className="size-4 shrink-0 text-foreground-secondary" />
				</>
			}
			search={keepsHistory ? t`Filter versions` : undefined}
			query={{ value: query, onValueChange: setQuery }}
			groups={groups}
			footer={[
				...(keepsHistory
					? [
							{
								label: t`Open History`,
								Icon: HistoryIcon,
								link: (
									<Link
										to="/projects/$project/networks/$name/versions"
										params={{ project, name }}
									/>
								),
							},
						]
					: []),
				{ label: t`Make a copy…`, Icon: CopyIcon, link: null },
			]}
		/>
	);
}
