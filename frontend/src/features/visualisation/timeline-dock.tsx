import { useLingui } from "@lingui/react/macro";
import type { Network } from "@tz-ps-conductor/sdk/generated/model";
import { DAY, formatLabel, snapshotStep } from "@/components/chart/time";
import { MapCardTimeline } from "@/features/visualisation/map-card";
import { useTimelineClock } from "@/features/visualisation/use-timeline-clock";

const NO_TRACE: number[] = [];

/** The one timeline a dashboard with linked timelines plays every map card on. */
export function TimelineDock({ network }: { network: Network }) {
	const { t, i18n } = useLingui();
	const period = network.timesteps ?? [];
	const { starts, step, running, speed, toggle, goTo, setSpeed } =
		useTimelineClock(`${network.project}/${network.name}`);
	const snapshot = starts[step];
	const stamp =
		snapshot === undefined
			? ""
			: formatLabel(i18n, period[snapshot] ?? "", {
					hour: (snapshotStep(period) ?? DAY) < DAY,
				});
	return (
		<section
			aria-label={t`Timeline for every map`}
			className="fixed inset-x-0 bottom-10 z-30 border-t bg-card px-4 py-2 shadow-float"
		>
			{starts.length === 0 ? (
				<p className="flex h-8 items-center text-muted-foreground text-sm">
					{t`Waiting for the maps to load their timelines…`}
				</p>
			) : (
				<MapCardTimeline
					compact={false}
					step={step}
					steps={starts.length}
					running={running}
					trace={NO_TRACE}
					stamp={stamp}
					onRun={toggle}
					onStep={goTo}
					speed={speed}
					onSpeed={setSpeed}
				/>
			)}
		</section>
	);
}
