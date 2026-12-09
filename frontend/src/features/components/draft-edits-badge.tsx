import { useLingui } from "@lingui/react/macro";

export function DraftEditsBadge({ count }: { count: number }) {
	const { t, i18n } = useLingui();
	const edited = i18n.number(count);
	return (
		<span
			title={t`${edited} edited in your draft`}
			className="rounded-full bg-warning/18 px-1.5 text-2xs font-medium text-foreground tabular-nums"
		>
			<span aria-hidden>{edited}</span>
			<span className="sr-only">{t`${edited} edited in your draft`}</span>
		</span>
	);
}
