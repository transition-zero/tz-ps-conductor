import { PlayIcon } from "@phosphor-icons/react";
import type { Network } from "#/sdk/generated/model/network";
import type { RunStatus } from "#/sdk/generated/model/runStatus";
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
	inFlight: RunStatus | undefined;
	next: "confirm" | "save" | "rebase";
	typesLoaded: boolean;
	compact: boolean;
	onClick: () => void;
}) {
	const saveFirst = next !== "confirm";
	if (compact) {
		if (inFlight !== undefined) {
			return (
				<StatusDot
					tone="active"
					pulse
					role="img"
					aria-label={`Status: ${inFlight}`}
					title={`Status: ${inFlight}`}
				/>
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
			<Button size="lg" disabled>
				Running…
			</Button>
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
