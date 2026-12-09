import { useLingui } from "@lingui/react/macro";
import type { Ref } from "react";
import { TooltipButton } from "@/components/tooltip-button";
import { Maximize2Icon } from "@/ui/icons";

export function FullViewButton({
	ref,
	onEnter,
}: {
	ref?: Ref<HTMLButtonElement>;
	onEnter: () => void;
}) {
	const { t } = useLingui();
	return (
		<TooltipButton
			variant="ghost"
			size="icon-sm"
			ref={ref}
			label={t`Full view`}
			side="bottom"
			onClick={onEnter}
		>
			<Maximize2Icon />
		</TooltipButton>
	);
}
