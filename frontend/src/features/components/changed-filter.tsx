import { useLingui } from "@lingui/react/macro";
import { useNavigate } from "@tanstack/react-router";
import { trackSettled } from "@/features/product-tips/track-settled";
import { PencilIcon } from "@/ui/icons";
import { Toggle } from "@/ui/toggle";

// Pressed, it sets `changed` in the URL, which `useChangedOnly` reads.
export function ChangedFilter({
	count,
	pressed,
}: {
	count: number;
	pressed: boolean;
}) {
	const { t, i18n } = useLingui();
	const navigate = useNavigate();
	const shown = i18n.number(count);
	return (
		<Toggle
			size="sm"
			pressed={pressed}
			onPressedChange={(next) => {
				void navigate({
					to: ".",
					search: ({ changed: _, ...rest }: Record<string, unknown>) =>
						next ? { ...rest, changed: true } : rest,
				});
				trackSettled("changed_only_toggled", {
					grid: "components",
					on: next ? "yes" : "no",
				});
			}}
			title={t`Changed only`}
			className="shrink-0 gap-1.5 rounded-full border border-border-strong text-foreground-secondary data-pressed:border-brand/40 data-pressed:bg-brand/10 data-pressed:text-brand data-pressed:shadow-none"
		>
			<PencilIcon className="size-3.5" />
			<span className="@max-5xl/toolbar:sr-only">{t`Changed · ${shown}`}</span>
			<span aria-hidden className="hidden tabular-nums @max-5xl/toolbar:inline">
				{shown}
			</span>
		</Toggle>
	);
}
