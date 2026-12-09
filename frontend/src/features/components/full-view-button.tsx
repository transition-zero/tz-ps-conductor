import { useLingui } from "@lingui/react/macro";
import type { Ref } from "react";
import { TooltipButton } from "@/components/tooltip-button";
import { Maximize2Icon, Minimize2Icon } from "@/ui/icons";

// While full, the view's bar holds Exit full view, so this one leaves the tab order.
export function FullViewButton({
	ref,
	full,
	onToggle,
}: {
	ref?: Ref<HTMLButtonElement>;
	full: boolean;
	onToggle: () => void;
}) {
	const { t } = useLingui();
	return (
		<TooltipButton
			variant="ghost"
			size="icon-sm"
			ref={ref}
			label={full ? t`Exit full view (Esc)` : t`Full view`}
			side="bottom"
			aria-hidden={full || undefined}
			tabIndex={full ? -1 : undefined}
			onClick={onToggle}
		>
			{full ? <Minimize2Icon /> : <Maximize2Icon />}
		</TooltipButton>
	);
}
