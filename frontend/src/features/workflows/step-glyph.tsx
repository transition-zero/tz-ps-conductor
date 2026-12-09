import { FLOW_CLASSES } from "@/features/workflows/constants";
import type { FlowType } from "@/features/workflows/steps";
import { cn } from "@/lib/utils";
import type { LucideIcon } from "@/ui/icons";

/** A step's round icon, filled in the colour of what it gives. */
export function StepGlyph({
	icon: Icon,
	flow,
	size = "default",
	className,
}: {
	icon: LucideIcon;
	flow: FlowType;
	size?: "default" | "sm";
	className?: string;
}) {
	return (
		<span
			aria-hidden
			className={cn(
				"grid shrink-0 place-items-center rounded-full text-white",
				size === "sm" ? "size-4.5" : "size-6",
				FLOW_CLASSES[flow].fill,
				className,
			)}
		>
			<Icon
				className={size === "sm" ? "size-2.5" : "size-3.5"}
				strokeWidth={2.25}
			/>
		</span>
	);
}
