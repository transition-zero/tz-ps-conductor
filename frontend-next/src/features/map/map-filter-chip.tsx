import { useLingui } from "@lingui/react/macro";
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
	return (
		<span className="pointer-events-auto inline-flex h-9 shrink-0 items-center gap-1 rounded-full border border-border-strong bg-card ps-3.5 pe-1.5 text-sm font-medium shadow-float">
			{t`${bus} bus`}
			<Button
				variant="ghost"
				size="xs"
				aria-label={t`Clear filter`}
				className="rounded-full font-normal text-foreground-secondary"
				onClick={onClear}
			>
				<XIcon />
				{t`Clear`}
			</Button>
		</span>
	);
}
