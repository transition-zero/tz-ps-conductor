import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { SolveOptionGroup } from "@tz-ps-conductor/sdk/generated/model";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { ChevronDownIcon } from "@/ui/icons";
import { ToggleGroup, ToggleGroupItem } from "@/ui/toggle-group";

export function SolveAdvanced({
	open,
	chosen,
	groups,
	group,
	onOpenChange,
	onGroupChange,
	children,
}: {
	open: boolean;
	chosen: number;
	groups: SolveOptionGroup[];
	group: string | undefined;
	onOpenChange: (open: boolean) => void;
	onGroupChange: (group: string) => void;
	children: ReactNode;
}) {
	const { t, i18n } = useLingui();
	return (
		<div className="flex flex-col gap-3 rounded-xl bg-background p-3">
			<div className="flex min-h-7 items-center justify-between gap-3">
				<button
					type="button"
					aria-expanded={open}
					onClick={() => onOpenChange(!open)}
					className="flex min-w-0 flex-1 items-center gap-2 rounded-md text-start font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
				>
					<ChevronDownIcon
						className={cn(
							"size-4 shrink-0 transition-transform",
							open && "rotate-180",
						)}
					/>
					{t`Advanced`}{" "}
					{chosen > 0 && (
						<span className="rounded-sm bg-brand-soft px-2 text-xs text-brand tabular-nums">
							{open
								? i18n.number(chosen)
								: t`${plural(chosen, { one: "# set", other: "# set" })}`}
						</span>
					)}
				</button>
				{open && groups.length > 1 && group !== undefined && (
					<ToggleGroup
						aria-label={t`Option group`}
						className="shrink-0 bg-foreground/7"
						size="xs"
						value={[group]}
						onValueChange={([next]) => {
							if (next !== undefined) onGroupChange(String(next));
						}}
					>
						{groups.map((each) => (
							<ToggleGroupItem key={each.slug} value={each.slug}>
								{each.label}
							</ToggleGroupItem>
						))}
					</ToggleGroup>
				)}
			</div>
			<div hidden={!open}>{children}</div>
		</div>
	);
}
