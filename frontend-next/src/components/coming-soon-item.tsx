import { useLingui } from "@lingui/react/macro";
import type { ComponentProps } from "react";
import { DropdownMenuItem } from "@/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

// A disabled item takes no pointer events, so the tooltip hangs on a wrapper.
export function ComingSoonItem(
	props: Omit<ComponentProps<typeof DropdownMenuItem>, "disabled">,
) {
	const { t } = useLingui();
	return (
		<Tooltip>
			<TooltipTrigger render={<div />}>
				<DropdownMenuItem disabled {...props} />
			</TooltipTrigger>
			<TooltipContent>{t`Coming soon`}</TooltipContent>
		</Tooltip>
	);
}
