import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { ChevronDownIcon } from "@/ui/icons";

export function SolveAdvanced({
	open,
	chosen,
	onOpenChange,
	children,
}: {
	open: boolean;
	chosen: number;
	onOpenChange: (open: boolean) => void;
	children: ReactNode;
}) {
	const { t, i18n } = useLingui();
	return (
		<div className="flex flex-col gap-3 rounded-xl bg-background p-3">
			<button
				type="button"
				aria-expanded={open}
				onClick={() => onOpenChange(!open)}
				className="flex items-center gap-2 rounded-md text-start font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
			>
				<ChevronDownIcon
					className={cn("size-4 transition-transform", open && "rotate-180")}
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
			<div hidden={!open}>{children}</div>
		</div>
	);
}
