import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useForm, useStore } from "@tanstack/react-form";
import { type QueryKey, useQuery, useQueryClient } from "@tanstack/react-query";
import { notFound } from "@tanstack/react-router";
import type {
	Network,
	NetworkSnapshotWeightings,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkQueryKey,
	getGetNetworkSnapshotWeightingsQueryKey,
	getGetNetworkSnapshotWeightingsQueryOptions,
	getListAllNetworksQueryKey,
	getListNetworksQueryKey,
	getListNetworkVersionsQueryKey,
	useWriteNetworkSnapshotWeightings,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { useState } from "react";
import {
	announceSaved,
	holdHandover,
	writeRefusal,
} from "@/features/drafts/draft-lock";
import { ReadFailed } from "@/features/networks/read-failed";
import { RefusalNotice } from "@/features/networks/refusal-notice";
import { useStaleReload } from "@/features/networks/use-stale-reload";
import {
	type DialogRefusal,
	describeWeighting,
	ifMatch,
	isGone,
	isRetired,
	matchesSpacing,
	refusalOf,
	weightingLabel,
	weightingNames,
	weightingProblem,
	weightingsFromSpacing,
} from "@/features/networks/utils";
import { track } from "@/features/product-tips/track";
import { problemOf } from "@/lib/errors";
import { Button } from "@/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/ui/dialog";
import { FieldError } from "@/ui/field";
import { TriangleAlert } from "@/ui/icons";
import { Input } from "@/ui/input";
import { Label } from "@/ui/label";
import { Skeleton } from "@/ui/skeleton";
import { toast } from "@/ui/toast";

function uniformValue(values: readonly number[]): number | undefined {
	const [first] = values;
	return first !== undefined && values.every((value) => value === first)
		? first
		: undefined;
}

export function EditWeightingsDialog({
	network,
	open,
	onOpenChange,
}: {
	network: Network;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	const [submitting, setSubmitting] = useState(false);
	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				if (next || !submitting) onOpenChange(next);
			}}
		>
			<DialogContent className="sm:max-w-130" showCloseButton={!submitting}>
				{open && (
					<EditWeightings
						network={network}
						onSubmittingChange={setSubmitting}
						onDone={() => onOpenChange(false)}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}

function EditWeightings({
	network,
	onSubmittingChange,
	onDone,
}: {
	network: Network;
	onSubmittingChange: (submitting: boolean) => void;
	onDone: () => void;
}) {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const { project, name } = network;
	// The form works on the axis and weightings the If-Match version holds, taken when
	// the dialog opens and replaced only by Reload: a background refetch must not swap
	// the form under a draft.
	const [opened, setOpened] = useState(() => ({
		version: network.version_id ?? undefined,
		timesteps: network.timesteps ?? [],
	}));
	const [held, setHeld] = useState<NetworkSnapshotWeightings>();
	const weightingsOptions = (at: string | undefined) =>
		getGetNetworkSnapshotWeightingsQueryOptions(
			project,
			name,
			at === undefined ? undefined : { version: at },
		);
	const read = useQuery(weightingsOptions(opened.version));
	if (held === undefined && read.data !== undefined) setHeld(read.data);
	if (isGone(read.error)) throw notFound();
	const { refusal, setRefusal, refuse, reload, reloading } = useStaleReload(
		network,
		(at) => queryClient.fetchQuery({ ...weightingsOptions(at), staleTime: 0 }),
	);
	// A write and a Reload never overlap: a write's late 412 would mark stale the
	// version Reload installed.
	const [writing, setWriting] = useState(false);

	const reloadWeightings = async () => {
		const fresh = await reload();
		if (fresh === undefined) return;
		setHeld(fresh.read);
		setOpened({
			version: fresh.network.version_id ?? undefined,
			timesteps: fresh.network.timesteps ?? [],
		});
	};

	const retired = held === undefined && isRetired(read.error);
	const shownRefusal: DialogRefusal | undefined =
		refusal ?? (retired ? { stale: true } : undefined);

	return (
		<div className="grid min-w-0 gap-4">
			<DialogHeader>
				<DialogTitle>{t`Edit snapshot weightings`}</DialogTitle>
				<DialogDescription className="text-foreground-secondary">
					{t`The hours each snapshot stands for in a solve. A value here applies to every snapshot.`}
				</DialogDescription>
			</DialogHeader>
			{shownRefusal !== undefined && (
				<RefusalNotice
					name={name}
					refusal={shownRefusal}
					onReload={() => void reloadWeightings()}
					busy={reloading || writing}
				/>
			)}
			{retired ? null : held === undefined && read.isError ? (
				<ReadFailed error={read.error} onRetry={() => void read.refetch()} />
			) : held === undefined ? (
				<Skeleton className="h-40 w-full" />
			) : (
				<WeightingsForm
					key={held.version_id}
					network={network}
					version={held.version_id}
					timesteps={opened.timesteps}
					weightings={held.weightings}
					onRefused={refuse}
					onEdited={() =>
						setRefusal((shown) => (shown?.stale ? shown : undefined))
					}
					reloading={reloading}
					onSubmittingChange={(next) => {
						setWriting(next);
						onSubmittingChange(next);
					}}
					onDone={onDone}
				/>
			)}
		</div>
	);
}

function WeightingsForm({
	network,
	version,
	timesteps,
	weightings,
	onRefused,
	onEdited,
	reloading,
	onSubmittingChange,
	onDone,
}: {
	network: Network;
	version: string;
	timesteps: readonly string[];
	weightings: Readonly<Record<string, number[]>>;
	onRefused: (refusal: DialogRefusal | undefined) => void;
	onEdited: () => void;
	reloading: boolean;
	onSubmittingChange: (submitting: boolean) => void;
	onDone: () => void;
}) {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const write = useWriteNetworkSnapshotWeightings({
		request: { headers: ifMatch(version) },
	});
	const { project, name } = network;
	const names = weightingNames(weightings);
	const [spacingProblem, setSpacingProblem] = useState<string>();
	const [refused, setRefused] = useState<Record<string, string>>({});
	const [spacing] = useState(() => weightingsFromSpacing(timesteps));

	const send = async (
		sent: Record<string, number[]>,
		title: string,
	): Promise<void> => {
		onRefused(undefined);
		setRefused({});
		setSpacingProblem(undefined);
		onSubmittingChange(true);
		try {
			const landed = await holdHandover(
				project,
				name,
				async () => {
					await write.mutateAsync({
						project,
						name,
						data: { weightings: sent, title },
					});
					track("network_edited", { what: "weightings" });
					announceSaved(project, name);
					return true;
				},
				false,
			);
			if (landed === undefined) {
				onRefused({
					stale: false,
					detail: writeRefusal(project, name),
				});
				return;
			}
			const refreshed: QueryKey[] = [
				getListNetworkVersionsQueryKey(project, name),
				getGetNetworkSnapshotWeightingsQueryKey(project, name),
				getListAllNetworksQueryKey(),
				getListNetworksQueryKey(project),
			];
			for (const queryKey of refreshed)
				void queryClient.invalidateQueries({ queryKey });
			// A reopen takes its If-Match from this read, so it must land first.
			await queryClient.invalidateQueries({
				queryKey: getGetNetworkQueryKey(project, name),
			});
			toast.add({ title: t`Weightings saved`, type: "success" });
			onDone();
		} catch (error) {
			const located: Record<string, string> = {};
			const unplaced: string[] = [];
			for (const { location, message } of problemOf(error)?.errors ?? []) {
				const field = location.replace(/\[\d+\]$/, "");
				if (names.includes(field)) located[field] ??= message;
				else unplaced.push(message);
			}
			setRefused(located);
			if (unplaced.length > 0)
				onRefused({ stale: false, detail: unplaced.join(" ") });
			else if (Object.keys(located).length === 0)
				onRefused(
					refusalOf(error, t`Could not save the weightings. Try again.`),
				);
		} finally {
			onSubmittingChange(false);
		}
	};

	const form = useForm({
		defaultValues: {
			weightings: names.map((each) => ({
				name: each,
				value: String(uniformValue(weightings[each] ?? []) ?? ""),
			})),
		},
		onSubmit: ({ value }) =>
			send(
				Object.fromEntries(
					value.weightings.map(({ name: each, value: text }) => {
						const current = weightings[each] ?? [];
						return [
							each,
							text.trim() === "" ? current : current.map(() => Number(text)),
						];
					}),
				),
				t`Edit snapshot weightings`,
			),
	});
	const values = useStore(form.store, (state) => state.values.weightings);
	const submitting = useStore(form.store, (state) => state.isSubmitting);
	const [busy, setBusy] = useState(false);
	const working = submitting || busy || reloading;
	const invalid = values.some(({ value }) => weightingProblem(value));
	const changed = values.some(({ name: each, value }) => {
		if (value.trim() === "") return false;
		const uniform = uniformValue(weightings[each] ?? []);
		return uniform === undefined || Number(value) !== uniform;
	});

	const weightBySpacing = async () => {
		if ("problem" in spacing) {
			setSpacingProblem(spacing.problem);
			return;
		}
		setBusy(true);
		try {
			await send(
				Object.fromEntries(names.map((each) => [each, spacing.hours])),
				t`Weight by spacing`,
			);
		} finally {
			setBusy(false);
		}
	};

	const offStep =
		"hours" in spacing &&
		names.some(
			(each) => !matchesSpacing(weightings[each] ?? [], spacing.hours),
		);
	const step = "hours" in spacing ? uniformValue(spacing.hours) : undefined;

	return (
		<form
			noValidate
			onSubmit={(event) => {
				event.preventDefault();
				void form.handleSubmit();
			}}
			className="grid min-w-0 gap-4"
		>
			{spacingProblem !== undefined && (
				<RefusalNotice
					name={name}
					refusal={{ stale: false, detail: spacingProblem }}
				/>
			)}
			<div className="grid gap-3">
				{names.map((each, index) => (
					<form.Field key={each} name={`weightings[${index}].value`}>
						{(field) => {
							const id = `weighting-${each}`;
							const error =
								refused[each] ?? weightingProblem(field.state.value);
							return (
								<div className="grid gap-1.5">
									<Label htmlFor={id}>{weightingLabel(each)}</Label>
									<Input
										id={id}
										inputMode="decimal"
										placeholder={t`Kept as is · ${describeWeighting(weightings[each] ?? [])}`}
										value={field.state.value}
										readOnly={working}
										aria-invalid={error !== undefined}
										aria-describedby={error ? `${id}-error` : undefined}
										onChange={(event) => {
											setRefused(({ [each]: _, ...rest }) => rest);
											setSpacingProblem(undefined);
											onEdited();
											field.handleChange(event.target.value);
										}}
									/>
									{error !== undefined && (
										<FieldError id={`${id}-error`} className="text-xs">
											{error}
										</FieldError>
									)}
								</div>
							);
						}}
					</form.Field>
				))}
			</div>
			{offStep && (
				<p className="flex items-center gap-2 text-foreground-secondary">
					<TriangleAlert className="size-4 shrink-0 text-warning" />
					{step === undefined
						? t`Weightings differ from the spacing.`
						: t`Weightings differ from the spacing (${plural(step, { one: "# hour", other: "# hours" })}).`}
				</p>
			)}
			<DialogFooter>
				<Button
					type="button"
					variant="outline"
					size="lg"
					className="sm:me-auto"
					disabled={working || ("hours" in spacing && !offStep)}
					onClick={() => void weightBySpacing()}
				>
					{t`Weight by spacing`}
				</Button>
				<Button
					type="button"
					variant="ghost"
					size="lg"
					disabled={working}
					onClick={onDone}
				>
					{t`Cancel`}
				</Button>
				<Button
					type="submit"
					size="lg"
					disabled={invalid || !changed || working}
				>
					{t`Set weightings`}
				</Button>
			</DialogFooter>
		</form>
	);
}
