import { useLingui } from "@lingui/react/macro";
import type { ReactElement } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

export function ComingSoon({ children }: { children: ReactElement }) {
	const { t } = useLingui();
	return (
		<Tooltip>
			<TooltipTrigger render={children} />
			<TooltipContent>{t`Coming soon`}</TooltipContent>
		</Tooltip>
	);
}
