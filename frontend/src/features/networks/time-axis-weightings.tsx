import { WarningIcon } from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { Network } from "@tz-ps-composer/sdk/generated/model/network";
import {
	getGetNetworkSnapshotWeightingsQueryOptions,
	useWriteNetworkSnapshotWeightings,
} from "@tz-ps-composer/sdk/generated/networks/networks";
import { useState } from "react";
import { toast } from "sonner";
import {
	problemSlug,
	readProblem,
	toastProblem,
} from "#/features/forms/problem";
import { ifMatch, settle } from "#/features/series/series-write";
import { plural } from "#/lib/format-number";
import { Alert, AlertDescription } from "#/ui/components/alert";
import { Button } from "#/ui/components/button";
import { SectionLabel } from "#/ui/components/page-header";
import { Skeleton } from "#/ui/components/skeleton";
import { SetWeightingsButton } from "./set-weightings-dialog";
import {
	distinctValues,
	weightingLabel,
	weightingsFromSpacing,
} from "./snapshot-weightings";

const LISTED = 4;

function DistinctValues({
	label,
	values,
}: {
	label: string;
	values: readonly number[];
}) {
	const distinct = distinctValues(values);
	const more = distinct.length - LISTED;
	return (
		<ul aria-label={`${label} weighting`} className="tabular-nums">
			{distinct.slice(0, LISTED).map(({ shown, count }) => (
				<li key={shown}>
					{shown} on {plural(count, "snapshot")}
				</li>
			))}
			{more > 0 && (
				<li className="text-muted-foreground">+{plural(more, "more value")}</li>
			)}
		</ul>
	);
}

export function TimeAxisWeightings({ network }: { network: Network }) {
	const { project, name } = network;
	const queryClient = useQueryClient();
	const [message, setMessage] = useState<string | undefined>(undefined);
	// Held through the refresh after the write, so neither action starts from the
	// version before it.
	const [busy, setBusy] = useState(false);
	const weightings = useQuery(
		getGetNetworkSnapshotWeightingsQueryOptions(project, name),
	);
	const write = useWriteNetworkSnapshotWeightings({
		request: { headers: ifMatch(network.version_id) },
	});

	if (weightings.data === undefined) {
		return weightings.isPending ? (
			<Skeleton className="h-16 w-full" />
		) : (
			<p className="text-muted-foreground text-sm">
				Snapshot weightings unavailable.
			</p>
		);
	}
	const names = Object.keys(weightings.data.weightings);
	if (names.length === 0) {
		return null;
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

	return (
		<div className="grid gap-2 border-t pt-3">
			<SectionLabel render={<p />}>Snapshot weightings</SectionLabel>
			<dl className="grid w-fit grid-cols-[auto_auto] gap-x-6 gap-y-1 text-sm">
				{names.map((each) => (
					<div key={each} className="contents">
						<dt className="text-muted-foreground">{weightingLabel(each)}</dt>
						<dd>
							<DistinctValues
								label={weightingLabel(each)}
								values={weightings.data.weightings[each] ?? []}
							/>
						</dd>
					</div>
				))}
			</dl>
			{message !== undefined && (
				<Alert variant="destructive">
					<WarningIcon />
					<AlertDescription>{message}</AlertDescription>
				</Alert>
			)}
			<div className="flex flex-wrap gap-2">
				<SetWeightingsButton
					network={network}
					weightings={weightings.data}
					disabled={busy}
					onOpen={() => setMessage(undefined)}
				/>
				<Button
					variant="outline"
					size="sm"
					disabled={busy}
					onClick={() => void setFromSpacing()}
				>
					Set from spacing
				</Button>
			</div>
		</div>
	);
}
