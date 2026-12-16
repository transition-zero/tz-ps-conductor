import { useLingui } from "@lingui/react/macro";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

export function DraftEditsBadge({ count }: { count: number }) {
	const { t, i18n } = useLingui();
	const edited = i18n.number(count);
	const label = t`${edited} edited in your draft`;
	return (
		<Tooltip>
			<TooltipTrigger
				render={
					<span className="rounded-full bg-warning/18 px-1.5 text-2xs font-medium text-foreground tabular-nums" />
				}
			>
				<span aria-hidden>{edited}</span>
				<span className="sr-only">{label}</span>
			</TooltipTrigger>
			<TooltipContent>{label}</TooltipContent>
		</Tooltip>
	);
}
