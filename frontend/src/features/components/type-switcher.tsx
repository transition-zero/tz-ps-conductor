import { useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import type { ComponentTypeSummary } from "@tz-ps-conductor/sdk/generated/model";
import { useContext } from "react";
import { PopupContainer } from "@/components/popup-container";
import { DraftEditsBadge } from "@/features/components/draft-edits-badge";
import { useTypeList } from "@/features/components/use-type-list";
import { type ListedType, typeSections } from "@/features/components/utils";
import { useCustomConstraints } from "@/features/constraints/use-custom-constraints";
import { typeCounts } from "@/features/drafts/draft";
import { useDraftRecord } from "@/features/drafts/use-draft-record";
import { ComponentGlyph } from "@/features/networks/component-glyph";
import { typeLabel } from "@/features/networks/utils";
import { componentTypeLink } from "@/features/shell/tab-links";
import { useMediaQuery } from "@/hooks/use-media-query";
import { cn } from "@/lib/utils";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { ChevronDown, ChevronRight } from "@/ui/icons";

export interface TypeSwitcherProps {
	project: string;
	name: string;
	version: string | null;
	type: string;
	declared: readonly ComponentTypeSummary[];
	counts: Readonly<Record<string, number>>;
	// The rows a filter leaves of the type's, while it hides any.
	shown?: number;
	listCovered?: boolean;
}

export function TypeSwitcher({
	project,
	name,
	version,
	type,
	declared,
	counts,
	shown,
	listCovered = false,
}: TypeSwitcherProps) {
	const { t, i18n } = useLingui();
	const container = useContext(PopupContainer);
	const flat = (each: ListedType): ListedType[] => [
		each,
		...each.children.flatMap(flat),
	];
	const custom = useCustomConstraints(project, name, version)?.length;
	const every = typeSections(declared, counts, {
		all: true,
		shown: type,
		custom,
	})
		.sections.flatMap((section) => section.types)
		.flatMap(flat);
	const current = every.find((each) => each.token === type);
	const common = every.filter((each) => !each.advanced);
	const advanced = every.filter((each) => each.advanced);
	// The list's own advanced-types toggle, so the two always agree.
	const showAdvanced = useTypeList((state) => state.advanced);
	const toggleAdvanced = useTypeList((state) => state.toggleAdvanced);
	const listHidden = useTypeList((state) => state.hidden);
	const wide = useMediaQuery("(min-width: 64rem)");
	const listShown = !listHidden && wide && !listCovered;
	const glyph = current?.glyph;
	const record = useDraftRecord(project, name, version === null);
	const edits = typeCounts(
		record && {
			baseVersion: record.baseVersion,
			entries: [...record.entries, ...(record.constraints ?? [])],
		},
	);
	const item = ({ token, glyph: shape, count }: ListedType) => {
		const held = edits.get(token);
		return (
			<DropdownMenuItem
				key={token}
				render={<Link {...componentTypeLink(project, name, version, token)} />}
				className={cn(
					"h-9 gap-2.5 rounded-md px-2.5 text-sm",
					token === type
						? "bg-accent font-medium"
						: "text-foreground-secondary",
				)}
			>
				<ComponentGlyph glyph={shape} />
				<span className="min-w-0 flex-1 truncate">{typeLabel(token)}</span>
				{held !== undefined && <DraftEditsBadge count={held} />}
				<span className="text-xs text-foreground-faint tabular-nums">
					{i18n.number(count)}
				</span>
			</DropdownMenuItem>
		);
	};

	const total = i18n.number(counts[type] ?? current?.count ?? 0);
	const rows = shown === undefined ? undefined : i18n.number(shown);
	const label = typeLabel(type);
	const face = (
		<>
			{glyph !== undefined && <ComponentGlyph glyph={glyph} />}
			<span
				aria-hidden={rows !== undefined}
				className="truncate @max-3xl/toolbar:sr-only"
			>
				{typeLabel(type)}
			</span>
			<span
				aria-hidden
				className="text-xs font-normal text-foreground-faint tabular-nums"
			>
				{rows === undefined ? total : t`${rows} of ${total}`}
			</span>
			{rows !== undefined && (
				<span className="sr-only">{t`${label}, ${rows} of ${total} shown`}</span>
			)}
		</>
	);
	if (listShown)
		return (
			<span
				title={typeLabel(type)}
				className="flex h-8 min-w-0 items-center gap-2 px-2 text-sm font-medium text-foreground"
			>
				{face}
			</span>
		);

	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				title={typeLabel(type)}
				className="flex h-8 min-w-0 items-center gap-2 rounded-md px-2 text-sm font-medium text-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring data-popup-open:bg-accent"
			>
				{face}
				<ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
			</DropdownMenuTrigger>
			<DropdownMenuContent
				container={container}
				align="start"
				className="w-60 p-1"
			>
				{common.map(item)}
				{advanced.length > 0 && (
					<>
						<DropdownMenuSeparator />
						<DropdownMenuItem
							closeOnClick={false}
							onClick={toggleAdvanced}
							className="h-8 gap-1.5 rounded-md px-2.5 text-sm text-muted-foreground"
						>
							{showAdvanced ? (
								<ChevronDown className="size-3.5" />
							) : (
								<ChevronRight className="size-3.5" />
							)}
							{showAdvanced ? t`Hide advanced types` : t`Show advanced types`}
						</DropdownMenuItem>
						{showAdvanced && advanced.map(item)}
					</>
				)}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
