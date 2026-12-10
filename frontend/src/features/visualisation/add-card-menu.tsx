import { useLingui } from "@lingui/react/macro";
import type { ReactNode, Ref } from "react";
import type { CardContent } from "@/features/visualisation/model";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import {
	ChartColumn,
	ChevronDownIcon,
	FileText,
	Hash,
	MapIcon,
	PanelsTopLeft,
	PlusIcon,
} from "@/ui/icons";

export function AddCardMenu({
	triggerRef,
	kinds,
	refused,
	variant = "outline",
	onPick,
}: {
	triggerRef?: Ref<HTMLButtonElement>;
	/** The kinds offered, in the menu's order. */
	kinds: readonly CardContent["kind"][];
	/** Kinds shown turned off, each with why. */
	refused?: Partial<Record<CardContent["kind"], string>>;
	variant?: "outline" | "default";
	onPick: (kind: CardContent["kind"]) => void;
}) {
	const { t } = useLingui();
	const items: Record<
		CardContent["kind"],
		{ icon: ReactNode; name: string; line: string }
	> = {
		chart: {
			icon: <ChartColumn />,
			name: t`Chart`,
			line: t`Bars, lines, areas or a pie`,
		},
		table: {
			icon: <PanelsTopLeft />,
			name: t`Table`,
			line: t`Several formulas side by side`,
		},
		metric: {
			icon: <Hash />,
			name: t`Metric`,
			line: t`One number: a run fact or a formula`,
		},
		markdown: {
			icon: <FileText />,
			name: t`Markdown`,
			line: t`Headings, lists, tables and links`,
		},
		map: {
			icon: <MapIcon />,
			name: t`Map`,
			line: t`Power flow on lines and links, over time`,
		},
		merit: {
			icon: <ChartColumn />,
			name: t`Merit order`,
			line: t`Supply stacks at the map's buses, in step with it`,
		},
	};
	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				render={
					<Button
						ref={triggerRef}
						variant={variant}
						aria-label={t`Add card`}
						className={cn(variant === "outline" && "bg-card", "max-sm:px-2")}
					/>
				}
			>
				<PlusIcon />
				<span className="max-sm:sr-only">{t`Add card`}</span>
				<ChevronDownIcon className="text-muted-foreground max-sm:hidden" />
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" className="w-75">
				{kinds.map((kind) => (
					<DropdownMenuItem
						key={kind}
						className="h-auto items-start gap-2.5 p-2 [&_svg]:mt-0.5"
						disabled={refused?.[kind] !== undefined}
						onClick={() => onPick(kind)}
					>
						{items[kind].icon}
						<span className="flex flex-col">
							<span className="font-medium">{items[kind].name}</span>
							<span className="text-muted-foreground text-xs">
								{refused?.[kind] ?? items[kind].line}
							</span>
						</span>
					</DropdownMenuItem>
				))}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
