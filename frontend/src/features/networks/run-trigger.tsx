import { PlayIcon } from "@phosphor-icons/react";
import type { Network } from "@tz-ps-composer/sdk/generated/model/network";
import type { Run } from "@tz-ps-composer/sdk/generated/model/run";
import {
	CancelRunButton,
	CancelRunIconButton,
} from "#/features/runs/cancel-run";
import { Button } from "#/ui/components/button";
import { StatusDot } from "#/ui/components/status";

export function RunTrigger({
	network,
	inFlight,
	next,
	typesLoaded,
	compact,
	onClick,
}: {
	network: Network;
	inFlight: Run | undefined;
	next: "confirm" | "save" | "rebase";
	typesLoaded: boolean;
	compact: boolean;
	onClick: () => void;
}) {
	const saveFirst = next !== "confirm";
	if (compact) {
		if (inFlight !== undefined) {
			// Hovering or focusing the dot swaps it for the stop button, which a touch
			// screen, with no hover, always shows.
			return (
				<span className="group/cancel grid place-items-center *:[grid-area:1/1]">
					<StatusDot
						tone="active"
						pulse
						role="img"
						aria-label={`Status: ${inFlight.status}`}
						title={`Status: ${inFlight.status}`}
						className="max-md:invisible group-focus-within/cancel:invisible group-hover/cancel:invisible"
					/>
					<CancelRunIconButton
						run={inFlight}
						label={`Cancel the run of ${network.name}`}
						className="group-focus-within/cancel:opacity-100 group-hover/cancel:opacity-100 md:opacity-0"
					/>
				</span>
			);
		}
		return (
			<Button
				variant="ghost"
				size="icon-xs"
				className="group/play"
				aria-label={`${saveFirst ? "Save and run" : "Run"} ${network.name}`}
				title={saveFirst ? "Save and run…" : "Run…"}
				disabled={saveFirst && !typesLoaded}
				onClick={onClick}
			>
				<PlayIcon
					weight="fill"
					className="size-3 text-muted-foreground group-hover/play:text-foreground"
				/>
			</Button>
		);
	}
	if (inFlight !== undefined) {
		return (
			<>
				<Button size="lg" disabled>
					Running…
				</Button>
				<CancelRunButton run={inFlight} />
			</>
		);
	}
	if (!saveFirst) {
		const solved = network.status === "succeeded";
		return (
			<Button
				size="lg"
				disabled={solved}
				title={solved ? "This version is already solved." : undefined}
				onClick={onClick}
			>
				<PlayIcon weight="fill" />
				Run…
			</Button>
		);
	}
	return (
		<Button size="lg" disabled={!typesLoaded} onClick={onClick}>
			<PlayIcon weight="fill" />
			Save and run…
		</Button>
	);
}
