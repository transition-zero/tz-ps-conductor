import { useLingui } from "@lingui/react/macro";
import { PILL } from "@/features/map/constants";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { XIcon } from "@/ui/icons";

export function MapFilterChip({
	bus,
	onClear,
}: {
	bus: string;
	onClear: () => void;
}) {
	const { t } = useLingui();
	const label = t`${bus} bus`;
	return (
		<span
			className={cn(
				PILL,
				"max-w-full min-w-0 gap-1 ps-3.5 pe-1.5 font-medium @max-xl/toolbar:ps-1.5",
			)}
		>
			<span className="min-w-0 truncate @max-xl/toolbar:sr-only" title={label}>
				{label}
			</span>
			<Button
				variant="ghost"
				size="xs"
				aria-label={t`Clear filter`}
				className="shrink-0 rounded-full font-normal text-foreground-secondary"
				onClick={onClear}
			>
				<XIcon />
				<span className="@max-xl/toolbar:sr-only">{t`Clear`}</span>
			</Button>
		</span>
	);
}
