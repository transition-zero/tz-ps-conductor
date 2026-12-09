import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { PILL } from "@/features/map/constants";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/ui/empty";

export function MapStatus({
	tilesFailed,
	unplotted,
	belowChip,
	onRetry,
	onRefreshRetry,
}: {
	tilesFailed: boolean;
	unplotted: number;
	belowChip: boolean;
	onRetry: () => void;
	onRefreshRetry?: () => void;
}) {
	const { t } = useLingui();
	return (
		<div
			className={cn(
				"pointer-events-none absolute inset-x-0 top-3 z-10 flex flex-col items-center gap-2 @max-xl:top-18",
				belowChip && "@max-xl:top-29",
			)}
		>
			<p role="status" className="sr-only">
				{tilesFailed && t`Map tiles didn't load`}
				{onRefreshRetry && t`The map didn't refresh`}
			</p>
			{onRefreshRetry && (
				<span className={cn(PILL, "ps-3.5 pe-1.5")}>
					<span aria-hidden>{t`The map didn't refresh`}</span>
					<Button
						variant="ghost"
						size="sm"
						className="rounded-full text-sm text-brand hover:text-brand"
						aria-label={t`Try again to refresh the map`}
						onClick={onRefreshRetry}
					>
						{t`Try again`}
					</Button>
				</span>
			)}
			{tilesFailed && (
				<span className={cn(PILL, "ps-3.5 pe-1.5")}>
					<span aria-hidden>{t`Map tiles didn't load`}</span>
					<Button
						variant="ghost"
						size="sm"
						className="rounded-full text-sm text-brand hover:text-brand"
						onClick={onRetry}
					>
						{t`Try again`}
					</Button>
				</span>
			)}
			{unplotted > 0 && (
				<span className={cn(PILL, "px-3.5")}>
					{t`${plural(unplotted, {
						one: "# bus not shown",
						other: "# buses not shown",
					})}`}
				</span>
			)}
		</div>
	);
}

export function MapStatusNoWebGL() {
	const { t } = useLingui();
	return (
		<Empty className="pb-24">
			<EmptyHeader>
				<EmptyTitle>{t`This device can't draw the map`}</EmptyTitle>
				<EmptyDescription>
					{t`Turn on hardware acceleration in your browser's settings, then reload the page.`}
				</EmptyDescription>
			</EmptyHeader>
		</Empty>
	);
}
