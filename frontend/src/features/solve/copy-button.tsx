import { useLingui } from "@lingui/react/macro";
import { writeClipboard } from "@/components/data-grid/clipboard";
import { TooltipButton } from "@/components/tooltip-button";
import { cn } from "@/lib/utils";
import { CopyIcon } from "@/ui/icons";
import { toast } from "@/ui/toast";

export function CopyButton({
	text,
	label,
	className,
}: {
	text: string;
	label: string;
	className?: string;
}) {
	const { t } = useLingui();
	return (
		<TooltipButton
			label={label}
			variant="ghost"
			size="icon-xs"
			className={cn("text-muted-foreground", className)}
			onClick={async () => {
				const copied = await writeClipboard(text);
				toast.add(
					copied
						? { title: t`Copied.` }
						: {
								title: t`Could not copy. Select the text instead.`,
								type: "error",
							},
				);
			}}
		>
			<CopyIcon />
		</TooltipButton>
	);
}
