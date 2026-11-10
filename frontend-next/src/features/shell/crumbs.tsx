import { Menu } from "@base-ui/react/menu";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
	getGetNetworkQueryOptions,
	getGetNetworkVersionQueryOptions,
	getListNetworksQueryOptions,
} from "@tz-ps-composer/sdk/generated/networks/networks";
import { getListProjectsQueryOptions } from "@tz-ps-composer/sdk/generated/projects/projects";
import type { ReactElement, ReactNode } from "react";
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
	FolderOpenIcon,
	FoldersIcon,
	type LucideIcon,
	SearchIcon,
} from "@/ui/icons";
import { useReadOnlyVersion } from "./read-only-version";

const TRIGGER =
	"flex h-8 shrink-0 items-center gap-1.5 rounded-md px-1.5 text-foreground-secondary transition-colors hover:bg-accent hover:text-foreground aria-expanded:bg-accent aria-expanded:text-foreground";

function Switcher({
	trigger,
	className,
	label,
	search,
	group,
	items,
	footer,
}: {
	trigger: ReactNode;
	className?: string;
	label: string;
	search: string;
	group: string;
	items: ReactNode;
	footer: { label: string; Icon: LucideIcon; link: ReactElement }[];
}) {
	const kept = footer.map(({ label }) => label);
	return (
		<Menu.FilterProvider
			filter={(text, query) =>
				kept.includes(text) ||
				text.toLowerCase().includes(query.trim().toLowerCase())
			}
		>
			<DropdownMenu>
				<DropdownMenuTrigger
					aria-label={label}
					className={cn(TRIGGER, className)}
				>
					{trigger}
				</DropdownMenuTrigger>
				<DropdownMenuContent className="w-80 p-2">
					<div className="flex h-10 items-center gap-2 rounded-md bg-muted px-3">
						<SearchIcon className="size-4 text-foreground-secondary" />
						<Menu.Input
							placeholder={search}
							aria-label={search}
							className="h-full flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
						/>
					</div>
					<Menu.List className="max-h-96 overflow-y-auto">
						<DropdownMenuGroup>
							<DropdownMenuLabel className="px-3 pt-3 pb-1">
								{group}
							</DropdownMenuLabel>
							{items}
						</DropdownMenuGroup>
						<DropdownMenuSeparator className="-mx-2 my-2" />
						{footer.map(({ label, Icon, link }) => (
							<DropdownMenuItem
								key={label}
								label={label}
								className={ROW}
								render={link}
							>
								<Icon />
								<span className="truncate">{label}</span>
							</DropdownMenuItem>
						))}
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
			className="mx-1 shrink-0 text-xl font-extralight text-border-strong select-none"
		>
			/
		</span>
	);
}

const ROW = "h-10 px-3";
const FIT = "min-w-0 shrink";

function ProjectItems({ project }: { project: string }) {
	// shortcut: the first 200 projects only; page through `total` once someone has more.
	const { data } = useQuery(getListProjectsQueryOptions({ limit: 200 }));
	return data?.items.map(({ name }) => (
		<DropdownMenuItem
			key={name}
			className={ROW}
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
				className={FIT}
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
				group={t`Projects`}
				items={<ProjectItems project={project} />}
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
			className={ROW}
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
				className={FIT}
				trigger={
					<>
						<span className="truncate text-foreground">{name}</span>
						<ChevronDownIcon className="size-4 shrink-0" />
					</>
				}
				search={t`Search networks`}
				group={t`Networks in this project`}
				items={<NetworkItems project={project} name={name} />}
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

export function VersionBadge({
	project,
	name,
}: {
	project: string;
	name: string;
}) {
	const { t, i18n } = useLingui();
	const readOnly = useReadOnlyVersion();
	const network = useQuery(getGetNetworkQueryOptions(project, name));
	const current = useQuery({
		...getGetNetworkVersionQueryOptions(
			project,
			name,
			network.data?.version_id ?? "",
		),
		enabled: readOnly === null && Boolean(network.data?.version_id),
	});
	const number = readOnly?.version_number ?? current.data?.version_number;
	return (
		<span className="flex h-8 shrink-0 items-center rounded-md bg-muted px-2.5 text-sm font-medium empty:hidden">
			{number !== undefined && t`V${i18n.number(number)}`}
		</span>
	);
}
