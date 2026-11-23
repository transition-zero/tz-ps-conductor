import { useLingui } from "@lingui/react/macro";
import { useNavigate, useParams } from "@tanstack/react-router";
import { type ComponentProps, type RefObject, useRef, useState } from "react";
import { useNewNetwork } from "@/features/networks/use-new-network";
import { useNewProject } from "@/features/projects/use-new-project";
import { cn } from "@/lib/utils";
import {
	Command,
	CommandDialog,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
} from "@/ui/command";
import {
	ArrowDownIcon,
	ArrowUpIcon,
	CornerDownLeftIcon,
	CustomFolder,
	CustomHome,
	CustomNetwork,
	FolderPlusIcon,
	type LucideIcon,
	PlusIcon,
} from "@/ui/icons";

type Entry = {
	label: string;
	icon: LucideIcon;
	run: () => void;
	opensDialog?: boolean;
};

export function CommandPalette({
	open,
	onOpenChange,
	returnFocus,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	returnFocus: RefObject<HTMLElement | null>;
}) {
	const openedDialog = useRef(false);
	return (
		<CommandDialog
			open={open}
			onOpenChange={onOpenChange}
			finalFocus={() => {
				const target = openedDialog.current ? false : returnFocus.current;
				openedDialog.current = false;
				return target;
			}}
		>
			<CommandPaletteBody
				onPick={(opensDialog) => {
					openedDialog.current = opensDialog;
					onOpenChange(false);
				}}
			/>
		</CommandDialog>
	);
}

export function CommandPaletteKbd({
	className,
	...props
}: ComponentProps<"kbd">) {
	return (
		<kbd
			className={cn(
				"inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-sm border bg-card px-1.5 font-sans text-xs leading-none text-muted-foreground",
				className,
			)}
			{...props}
		/>
	);
}

function CommandPaletteBody({
	onPick,
}: {
	onPick: (opensDialog: boolean) => void;
}) {
	const { t } = useLingui();
	const navigate = useNavigate();
	const { project } = useParams({ strict: false });
	const [query, setQuery] = useState("");

	const navigation: Entry[] = [
		{ label: t`Home`, icon: CustomHome, run: () => navigate({ to: "/" }) },
		{
			label: t`Projects`,
			icon: CustomFolder,
			run: () => navigate({ to: "/projects" }),
		},
		{
			label: t`Networks`,
			icon: CustomNetwork,
			run: () => navigate({ to: "/networks" }),
		},
		{
			label: t`New project`,
			icon: FolderPlusIcon,
			run: () => useNewProject.setState({ open: true }),
			opensDialog: true,
		},
		{
			label:
				project === undefined ? t`New network` : t`New network in ${project}`,
			icon: PlusIcon,
			run: () => useNewNetwork.getState().open("blank", project),
			opensDialog: true,
		},
	];
	const needle = query.trim().toLowerCase();
	const shown = navigation.filter((entry) =>
		entry.label.toLowerCase().includes(needle),
	);

	return (
		<Command shouldFilter={false} loop vimBindings={false}>
			<CommandInput
				autoFocus
				value={query}
				onValueChange={setQuery}
				placeholder={t`Search…`}
			>
				<CommandPaletteKbd>{t`Esc`}</CommandPaletteKbd>
			</CommandInput>
			<CommandList>
				<CommandEmpty aria-hidden>{t`No results found.`}</CommandEmpty>
				{shown.length > 0 && (
					<CommandGroup heading={t`Navigate`}>
						{shown.map(({ label, icon: Icon, run, opensDialog = false }) => (
							<CommandItem
								key={label}
								value={label}
								onSelect={() => {
									onPick(opensDialog);
									run();
								}}
							>
								<Icon />
								<span className="min-w-0 truncate">{label}</span>
							</CommandItem>
						))}
					</CommandGroup>
				)}
			</CommandList>
			<div role="status" className="sr-only">
				{shown.length === 0 && t`No results found.`}
			</div>
			<footer className="flex h-11 items-center gap-5 border-t px-6 text-sm text-muted-foreground">
				<span className="flex items-center gap-1.5">
					<CommandPaletteKbd>
						<ArrowUpIcon className="size-3" />
						<ArrowDownIcon className="size-3" />
					</CommandPaletteKbd>
					{t`navigate`}
				</span>
				<span className="flex items-center gap-1.5">
					<CommandPaletteKbd>
						<CornerDownLeftIcon className="size-3" />
					</CommandPaletteKbd>
					{t`open`}
				</span>
				<span className="flex items-center gap-1.5">
					<CommandPaletteKbd>{t`esc`}</CommandPaletteKbd>
					{t`close`}
				</span>
			</footer>
		</Command>
	);
}
