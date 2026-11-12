import { useLingui } from "@lingui/react/macro";
import { InfoIcon } from "@/ui/icons";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

export function HelpTooltip({
	label,
	help,
}: {
	label: string;
	help: string | null | undefined;
}) {
	const { t } = useLingui();
	if (!help) return null;
	return (
		<Tooltip>
			<TooltipTrigger
				render={
					<button
						type="button"
						aria-label={t`About ${label}`}
						className="flex text-muted-foreground hover:text-foreground"
					/>
				}
			>
				<InfoIcon className="size-3.5" />
			</TooltipTrigger>
			<TooltipContent className="max-w-xs">{help}</TooltipContent>
		</Tooltip>
	);
}
