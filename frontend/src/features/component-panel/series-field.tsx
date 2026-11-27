import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { BOXED } from "@/features/component-panel/constants";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { ChartLineIcon, XIcon } from "@/ui/icons";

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
	return (
		<div
			className={cn(
				"flex items-center gap-2 rounded-lg border px-3",
				BOXED,
				loaded && "bg-warning/10",
			)}
		>
			<ChartLineIcon className="size-3.5 shrink-0 text-muted-foreground" />
			<span className="min-w-0 truncate text-sm">
				{Number.isFinite(steps)
					? plural(steps, {
							one: "Time series · # step",
							other: "Time series · # steps",
						})
					: t`Time series`}
			</span>
			<span className="ms-auto flex gap-0.5">
				{onOpen !== undefined && (
					<Button
						type="button"
						variant="outline"
						size="sm"
						aria-label={t`Open ${label}`}
						onClick={onOpen}
					>
						{t`Open`}
					</Button>
				)}
				{onRemove !== undefined && (
					<Button
						type="button"
						variant="ghost"
						size="icon-sm"
						aria-label={t`Remove the ${label} series`}
						onClick={onRemove}
					>
						<XIcon />
					</Button>
				)}
			</span>
		</div>
	);
}
