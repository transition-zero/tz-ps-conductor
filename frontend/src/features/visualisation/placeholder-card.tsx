import { useLingui } from "@lingui/react/macro";

/** A card of a kind this build does not draw, in its place on the dashboard. */
export function PlaceholderCard({ label }: { label: string }) {
	const { t } = useLingui();
	return (
		<figure className="flex h-full min-h-26 flex-col gap-1 rounded-lg border border-border-strong border-dashed bg-muted p-5">
			<figcaption className="truncate text-muted-foreground text-sm">
				{label}
			</figcaption>
			<span className="text-foreground-secondary text-xs">
				{t`This card needs a newer version of Conductor.`}
			</span>
		</figure>
	);
}
