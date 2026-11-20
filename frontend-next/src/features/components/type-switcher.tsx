import { useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import type { ComponentTypeSummary } from "@tz-ps-conductor/sdk/generated/model";
import { useState } from "react";
import { type ListedType, typeSections } from "@/features/components/utils";
import { ComponentGlyph } from "@/features/networks/component-glyph";
import { typeLabel } from "@/features/networks/utils";
import { componentTypeLink } from "@/features/shell/tab-links";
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
}

// The table's title, which opens every type to switch to, as the list beside it does.
export function TypeSwitcher({
	project,
	name,
	version,
	type,
	declared,
	counts,
}: TypeSwitcherProps) {
	const { t, i18n } = useLingui();
	const common = typeSections(declared, counts, {
		all: false,
	}).sections.flatMap((section) => section.types);
	const listed = new Set(common.map((each) => each.token));
	const advanced = typeSections(declared, counts, { all: true })
		.sections.flatMap((section) => section.types)
		.filter((each) => !listed.has(each.token));
	const [showAdvanced, setShowAdvanced] = useState(
		advanced.some((each) => each.token === type),
	);
	const glyph = declared.find((each) => each.url_token === type)?.display.glyph;
	const item = ({ token, glyph: shape, count }: ListedType) => (
		<DropdownMenuItem
			key={token}
			render={<Link {...componentTypeLink(project, name, version, token)} />}
			className={cn(
				"h-9 gap-2.5 rounded-md px-2.5 text-sm",
				token === type ? "bg-accent font-medium" : "text-foreground-secondary",
			)}
		>
			<ComponentGlyph glyph={shape} />
			<span className="min-w-0 flex-1 truncate">{typeLabel(token)}</span>
			<span className="text-xs text-foreground-faint tabular-nums">
				{i18n.number(count)}
			</span>
		</DropdownMenuItem>
	);

	return (
		<DropdownMenu>
			<DropdownMenuTrigger className="flex h-8 min-w-0 items-center gap-2 rounded-md px-2 text-sm font-medium text-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring data-popup-open:bg-accent">
				{glyph !== undefined && <ComponentGlyph glyph={glyph} />}
				<span className="truncate">{typeLabel(type)}</span>
				<span
					aria-hidden
					className="text-xs font-normal text-foreground-faint tabular-nums"
				>
					{i18n.number(counts[type] ?? 0)}
				</span>
				<ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
			</DropdownMenuTrigger>
			<DropdownMenuContent align="start" className="w-60 p-1">
				{common.map(item)}
				{advanced.length > 0 && (
					<>
						<DropdownMenuSeparator />
						<DropdownMenuItem
							closeOnClick={false}
							onClick={() => setShowAdvanced((shown) => !shown)}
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
