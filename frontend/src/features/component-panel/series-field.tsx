import { useLingui } from "@lingui/react/macro";
import { BOXED } from "@/features/component-panel/constants";
import {
	SeriesChipButton,
	SeriesChipFace,
} from "@/features/components/component-grid";
import { seriesLabel, seriesStepsLabel } from "@/features/components/utils";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { XIcon } from "@/ui/icons";

export function SeriesField({
	steps,
	label,
	loaded = false,
	onOpen,
	onRemove,
}: {
	steps: number;
	// The field's display name, which names the buttons.
	label: string;
	// A series the panel holds for a component it has not added yet.
	loaded?: boolean;
	onOpen?: () => void;
	onRemove?: () => void;
}) {
	const { t } = useLingui();
	const stepsText = seriesStepsLabel(steps);
	return (
		<div
			className={cn(
				// Clear of the floating label's strip over the top edge.
				"flex items-center gap-2 rounded-lg border px-3 pt-1",
				BOXED,
				loaded && "bg-warning/10",
			)}
		>
			{onOpen === undefined ? (
				<SeriesChipFace
					text={seriesLabel(steps)}
					short={stepsText}
					draft={loaded}
				/>
			) : (
				<SeriesChipButton
					label={t`Open ${label}, ${stepsText}`}
					short={stepsText}
					draft={loaded}
					onOpen={onOpen}
				/>
			)}
			{onRemove !== undefined && (
				<Button
					type="button"
					variant="ghost"
					size="icon-xs"
					className="ms-auto"
					aria-label={t`Remove the ${label} series`}
					onClick={onRemove}
				>
					<XIcon />
				</Button>
			)}
		</div>
	);
}
