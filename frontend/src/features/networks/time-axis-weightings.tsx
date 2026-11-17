import { WarningIcon } from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import {
	getGetNetworkSnapshotWeightingsQueryOptions,
	useWriteNetworkSnapshotWeightings,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import {
	problemSlug,
	readProblem,
	toastProblem,
} from "#/features/forms/problem";
import { ifMatch, settle } from "#/features/series/series-write";
import { Alert, AlertDescription } from "#/ui/components/alert";
import { Button } from "#/ui/components/button";
import { Skeleton } from "#/ui/components/skeleton";
import { SetWeightingsButton } from "./set-weightings-dialog";
import {
	describeWeighting,
	isSameWeighting,
	weightingLabel,
	weightingsFromSpacing,
} from "./snapshot-weightings";

// The card's header holds the actions and its body the summary, so one hook keeps
// the write state both of them share.
export function useTimeAxisWeightings(network: Network): {
	actions: ReactNode;
	summary: ReactNode;
} {
	const { project, name } = network;
	const hasAxis = (network.timesteps ?? []).length > 0;
	const queryClient = useQueryClient();
	const [message, setMessage] = useState<string | undefined>(undefined);
	// Held through the refresh after the write, so neither action starts from the
	// version before it.
	const [busy, setBusy] = useState(false);
	const weightings = useQuery({
		...getGetNetworkSnapshotWeightingsQueryOptions(project, name),
		enabled: hasAxis,
	});
	const write = useWriteNetworkSnapshotWeightings({
		request: { headers: ifMatch(network.version_id) },
	});

	if (!hasAxis) {
		return { actions: null, summary: null };
	}
	if (weightings.data === undefined) {
		return {
			actions: null,
			summary: weightings.isPending ? (
				<Skeleton className="h-5 w-48" />
			) : (
				<p className="text-muted-foreground text-sm">
					Snapshot weightings unavailable.
				</p>
			),
		};
	}
	const data = weightings.data;
	const names = Object.keys(data.weightings);
	if (names.length === 0) {
		return { actions: null, summary: null };
	}

	const setFromSpacing = async () => {
		setMessage(undefined);
		const spacing = weightingsFromSpacing(network.timesteps ?? []);
		if ("problem" in spacing) {
			setMessage(spacing.problem);
			return;
		}
		setBusy(true);
		try {
			await setWeightings(spacing.hours);
		} finally {
			setBusy(false);
		}
	};

	const setWeightings = async (hours: number[]) => {
		try {
			await write.mutateAsync({
				project,
				name,
				data: {
					weightings: Object.fromEntries(names.map((each) => [each, hours])),
					title: "Set snapshot weightings from spacing",
				},
			});
		} catch (error) {
			const problem = readProblem(error);
			if (
				problem !== undefined &&
				problemSlug(problem) === "precondition-failed"
			) {
				await settle(queryClient, network);
				toast.error(`${name} changed since it was shown. Try again.`);
			} else {
				toastProblem(error, "Could not set the weightings.");
			}
			return;
		}
		await settle(queryClient, network);
		toast.success(`Set the weightings of ${name} from the snapshot spacing.`);
	};

	const kinds = names.map((each) => ({
		name: each,
		values: data.weightings[each] ?? [],
	}));
	const [first] = kinds;
	const shared =
		first !== undefined &&
		kinds.every((kind) => isSameWeighting(kind.values, first.values));
	const spacing = weightingsFromSpacing(network.timesteps ?? []);
	const offStep =
		"hours" in spacing &&
		kinds.some((kind) => !isSameWeighting(kind.values, spacing.hours));

	return {
		actions: (
			<>
				<SetWeightingsButton
					network={network}
					weightings={data}
					disabled={busy}
					onOpen={() => setMessage(undefined)}
				/>
				<Button
					variant="outline"
					size="sm"
					disabled={busy}
					onClick={() => void setFromSpacing()}
				>
					Weight by spacing
				</Button>
			</>
		),
		summary: (
			<div className="grid gap-1 text-sm">
				{shared && first !== undefined ? (
					<p>
						<span className="text-muted-foreground">Weightings</span>{" "}
						<span className="tabular-nums">
							{describeWeighting(first.values)}
						</span>
					</p>
				) : (
					<div className="grid gap-0.5">
						<p className="text-muted-foreground">Weightings</p>
						<dl
							aria-label="Weightings"
							className="grid w-fit grid-cols-[auto_auto] gap-x-3 gap-y-0.5"
						>
							{kinds.map((kind) => (
								<div key={kind.name} className="contents">
									<dt className="ps-3 text-muted-foreground">
										{weightingLabel(kind.name)}
									</dt>
									<dd className="tabular-nums">
										{describeWeighting(kind.values)}
									</dd>
								</div>
							))}
						</dl>
					</div>
				)}
				{offStep && (
					<p className="flex items-center gap-2 text-muted-foreground">
						<WarningIcon className="size-4 text-warning-accent" aria-hidden />
						Weightings differ from the spacing.
					</p>
				)}
				{message !== undefined && (
					<Alert variant="destructive" className="w-0 min-w-full">
						<WarningIcon />
						<AlertDescription>{message}</AlertDescription>
					</Alert>
				)}
			</div>
		),
	};
}
