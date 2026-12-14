import {
	STEP_TONE_CLASSES,
	type StepTone,
} from "@/features/workflows/constants";
import { cn } from "@/lib/utils";
import type { LucideIcon } from "@/ui/icons";

export function WorkflowStepIcon({
	tone,
	icon: Icon,
	className,
}: {
	tone: StepTone;
	icon: LucideIcon;
	className?: string;
}) {
	return (
		<span
			aria-hidden
			data-slot="step-icon"
			className={cn(
				"grid size-6 shrink-0 place-items-center rounded-full text-background",
				STEP_TONE_CLASSES[tone],
				className,
			)}
		>
			<Icon className="size-3.5 text-background" strokeWidth={2.25} />
		</span>
	);
}
