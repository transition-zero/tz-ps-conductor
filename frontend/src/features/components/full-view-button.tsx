import { useLingui } from "@lingui/react/macro";
import { TooltipButton } from "@/components/tooltip-button";
import { Maximize2Icon, Minimize2Icon } from "@/ui/icons";

export function FullViewButton({
	full,
	onToggle,
}: {
	full: boolean;
	onToggle: () => void;
}) {
	const { t } = useLingui();
	return (
		<TooltipButton
			variant="ghost"
			size="icon-sm"
			label={full ? t`Exit full view (Esc)` : t`Full view`}
			aria-label={full ? t`Exit full view` : t`Full view`}
			side="bottom"
			onClick={onToggle}
		>
			{full ? <Minimize2Icon /> : <Maximize2Icon />}
		</TooltipButton>
	);
}
