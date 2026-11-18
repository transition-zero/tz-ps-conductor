import { useQueryClient } from "@tanstack/react-query";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import type { NetworkSnapshotWeightings } from "@tz-ps-conductor/sdk/generated/model/networkSnapshotWeightings";
import { useWriteNetworkSnapshotWeightings } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { useState } from "react";
import { toast } from "sonner";
import { useAppForm } from "#/features/forms/app-form";
import { FieldControl } from "#/features/forms/field-message";
import { problemSlug, readProblem } from "#/features/forms/problem";
import { shownError, useRefusal } from "#/features/forms/refusal";
import { ifMatch, settle } from "#/features/series/series-write";
import { Button } from "#/ui/components/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "#/ui/components/dialog";
import { Field, FieldError, FieldLabel } from "#/ui/components/field";
import { Input } from "#/ui/components/input";
import {
	uniformValue,
	weightingLabel,
	weightingProblem,
} from "./snapshot-weightings";

interface Props {
	network: Network;
	weightings: NetworkSnapshotWeightings;
}

export function SetWeightingsButton({
	network,
	weightings,
	disabled,
	onOpen,
}: Props & { disabled: boolean; onOpen: () => void }) {
	const [open, setOpen] = useState(false);
	const [submitting, setSubmitting] = useState(false);

	return (
		<>
			<Button
				variant="outline"
				size="sm"
				disabled={disabled}
				onClick={() => {
					onOpen();
					setOpen(true);
				}}
			>
				Edit weightings…
			</Button>
			<Dialog
				open={open}
				onOpenChange={(next) => {
					if (next || !submitting) {
						setOpen(next);
					}
				}}
			>
				<DialogContent className="sm:max-w-md">
					{open && (
						<SetWeightings
							network={network}
							weightings={weightings}
							onSubmittingChange={setSubmitting}
							onDone={() => setOpen(false)}
						/>
					)}
				</DialogContent>
			</Dialog>
		</>
	);
}

function SetWeightings({
	network,
	weightings,
	onSubmittingChange,
	onDone,
}: Props & {
	onSubmittingChange: (submitting: boolean) => void;
	onDone: () => void;
}) {
	const queryClient = useQueryClient();
	const { refusal, reset, refuse, show, clear } = useRefusal<string>();
	// The weightings the form was filled from. A refresh after a refusal must not move
	// If-Match on to a version the form never showed.
	const [opened] = useState(weightings);
	const write = useWriteNetworkSnapshotWeightings({
		request: { headers: ifMatch(opened.version_id) },
	});
	const held = opened.weightings;

	const form = useAppForm({
		defaultValues: {
			weightings: Object.entries(held).map(([name, values]) => ({
				name,
				value: String(uniformValue(values) ?? ""),
			})),
		},
		onSubmit: async ({ value }) => {
			reset();
			const sent = Object.fromEntries(
				value.weightings.map(({ name, value: text }) => {
					const current = held[name] ?? [];
					return [
						name,
						text.trim() === "" ? current : current.map(() => Number(text)),
					];
				}),
			);
			onSubmittingChange(true);
			try {
				try {
					await write.mutateAsync({
						project: network.project,
						name: network.name,
						data: { weightings: sent, title: "Set snapshot weightings" },
					});
				} catch (error) {
					const problem = readProblem(error);
					if (
						problem !== undefined &&
						problemSlug(problem) === "precondition-failed"
					) {
						await settle(queryClient, network);
						show({
							fields: {},
							form: `${network.name} changed since you opened this. Close it and open it again to set the weightings it holds now.`,
						});
					} else {
						refuse(error, Object.keys(held));
					}
					return;
				}
				await settle(queryClient, network);
				toast.success(`Set the snapshot weightings of ${network.name}.`);
				onDone();
			} finally {
				onSubmittingChange(false);
			}
		},
	});

	return (
		<form
			noValidate
			onSubmit={(event) => {
				event.preventDefault();
				void form.handleSubmit();
			}}
			className="grid min-w-0 gap-4"
		>
			<DialogHeader>
				<DialogTitle>Edit snapshot weightings</DialogTitle>
				<DialogDescription>
					The hours each snapshot stands for in a solve. A value here applies to
					every snapshot.
				</DialogDescription>
			</DialogHeader>
			{refusal.form !== undefined && <FieldError>{refusal.form}</FieldError>}
			<form.Field name="weightings" mode="array">
				{(list) =>
					list.state.value.map(({ name }, index) => (
						<form.Field
							key={name}
							name={`weightings[${index}].value`}
							validators={{ onChange: ({ value }) => weightingProblem(value) }}
						>
							{(field) => {
								const message = shownError(
									refusal.fields[name],
									field.state.meta,
								);
								const id = `set-weighting-${name}`;
								return (
									<Field data-invalid={message !== undefined}>
										<FieldLabel htmlFor={id}>{weightingLabel(name)}</FieldLabel>
										<FieldControl error={message}>
											<Input
												id={id}
												inputMode="decimal"
												placeholder="Kept as is"
												value={field.state.value}
												onBlur={field.handleBlur}
												onChange={(event) => {
													clear(name);
													field.handleChange(event.target.value);
												}}
											/>
										</FieldControl>
									</Field>
								);
							}}
						</form.Field>
					))
				}
			</form.Field>
			<form.Subscribe selector={(state) => state.isSubmitting}>
				{(submitting) => (
					<DialogFooter>
						<Button
							type="button"
							variant="outline"
							disabled={submitting}
							onClick={onDone}
						>
							Cancel
						</Button>
						<Button type="submit" disabled={submitting}>
							{submitting ? "Setting…" : "Set weightings"}
						</Button>
					</DialogFooter>
				)}
			</form.Subscribe>
		</form>
	);
}
