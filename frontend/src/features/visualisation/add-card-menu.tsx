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
	PanelsTopLeft,
	PlusIcon,
} from "@/ui/icons";

export function AddCardMenu({
	triggerRef,
	kinds,
	variant = "outline",
	size = "default",
	onPick,
}: {
	triggerRef?: Ref<HTMLButtonElement>;
	/** The kinds offered, in the menu's order. */
	kinds: readonly CardContent["kind"][];
	variant?: "outline" | "default";
	size?: "default" | "lg";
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
	};
	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				render={
					<Button
						ref={triggerRef}
						variant={variant}
						size={size}
						aria-label={t`Add card`}
						className={cn(variant === "outline" && "bg-card", "max-sm:px-2")}
					/>
				}
			>
				<PlusIcon />
				<span className="max-sm:sr-only">{t`Add card`}</span>
				<ChevronDownIcon
					className={cn(
						variant === "outline" && "text-muted-foreground",
						"max-sm:hidden",
					)}
				/>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" className="w-75">
				{kinds.map((kind) => (
					<DropdownMenuItem
						key={kind}
						className="h-auto items-start gap-2.5 p-2 [&_svg]:mt-0.5"
						onClick={() => onPick(kind)}
					>
						{items[kind].icon}
						<span className="flex flex-col">
							<span className="font-medium">{items[kind].name}</span>
							<span className="text-muted-foreground text-xs">
								{items[kind].line}
							</span>
						</span>
					</DropdownMenuItem>
				))}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
