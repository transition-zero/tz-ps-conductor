import { useLingui } from "@lingui/react/macro";
import { useForm, useStore } from "@tanstack/react-form";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ApiError } from "@tz-ps-conductor/sdk/client";
import {
	getGetNetworkQueryKey,
	getListNetworksQueryKey,
	useCreateNetwork,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { useEffect, useState } from "react";
import { nextNewName } from "@/features/forms/names";
import {
	NewNetworkFields,
	NewNetworkFieldsProblem,
} from "@/features/networks/new-network-fields";
import { TimeAxisFields } from "@/features/networks/time-axis/time-axis-fields";
import {
	defaultTimeAxis,
	timeAxisProblem,
	timeAxisTimesteps,
} from "@/features/networks/time-axis/utils";
import type { NewNetworkFieldsState } from "@/features/networks/use-new-network-fields";
import { track } from "@/features/product-tips/track";
import { useRefreshLists } from "@/features/projects/use-refresh-lists";
import { problemOf } from "@/lib/errors";
import { resetPath } from "@/lib/query-client";
import { Button } from "@/ui/button";
import { DialogFooter } from "@/ui/dialog";

export function BlankNetworkPanel({
	fields,
	active,
	autoFocus,
	onBusyChange,
	onDone,
}: {
	fields: NewNetworkFieldsState;
	active: boolean;
	autoFocus: boolean;
	onBusyChange: (busy: boolean) => void;
	onDone: () => void;
}) {
	const { t } = useLingui();
	const refreshLists = useRefreshLists();
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const createNetwork = useCreateNetwork();
	const { destination } = fields;
	const [problem, setProblem] = useState<string>();

	useEffect(() => {
		if (active) return;
		setProblem(undefined);
	}, [active]);

	const form = useForm({
		defaultValues: { axis: defaultTimeAxis() },
		onSubmit: async ({ value }) => {
			setProblem(undefined);
			fields.setTaken(undefined);
			onBusyChange(true);
			const shared = fields.form.state.values;
			const name = shared.name.trim();
			let project = destination.form.state.values.project;
			try {
				const ensured = await destination.ensureProject(setProblem);
				if (ensured === undefined) return;
				project = ensured;
				const description = shared.description.trim();
				const timesteps = timeAxisTimesteps(value.axis);
				const created = await createNetwork.mutateAsync({
					project,
					data: {
						name,
						framework: destination.form.state.values.framework,
						...(description !== "" && { description }),
						...(timesteps && { timesteps }),
					},
				});
				track("network_created", {
					framework: created.framework.toLowerCase(),
					source: "blank",
				});
				await queryClient.cancelQueries({
					queryKey: getListNetworksQueryKey(project),
				});
				onDone();
				void refreshLists();
				// A network deleted under this name in another tab may still be cached here.
				void resetPath(
					queryClient,
					getGetNetworkQueryKey(created.project, created.name)[0],
				);
				void navigate({
					to: "/projects/$project/networks/$name",
					params: { project: created.project, name: created.name },
				});
			} catch (error) {
				const taken = error instanceof ApiError && error.status === 409;
				if (taken) void refreshLists();
				if (!taken || !fields.refuseName({ project, name }))
					setProblem(
						problemOf(error)?.detail ??
							t`Could not create the network. Try again.`,
					);
			} finally {
				onBusyChange(false);
			}
		},
	});
	const axis = useStore(form.store, (state) => state.values.axis);
	const isSubmitting = useStore(form.store, (state) => state.isSubmitting);

	const { networkNames, networksSettled } = destination;
	const shownProblem = problem ?? destination.loadProblem;
	const ready = fields.ready && timeAxisProblem(axis) === undefined;

	return (
		<form
			noValidate
			onSubmit={(event) => {
				event.preventDefault();
				if (ready && !isSubmitting) void form.handleSubmit();
			}}
			className="grid grid-cols-1 gap-4"
		>
			{shownProblem !== undefined && (
				<NewNetworkFieldsProblem>{shownProblem}</NewNetworkFieldsProblem>
			)}
			<NewNetworkFields
				fields={fields}
				active={active}
				suggestion={
					networksSettled ? nextNewName(t`Network`, networkNames) : undefined
				}
				autoFocus={autoFocus}
			/>
			<form.Field name="axis">
				{(field) => (
					<TimeAxisFields
						value={field.state.value}
						onChange={field.handleChange}
					/>
				)}
			</form.Field>
			<DialogFooter>
				<Button
					type="button"
					variant="outline"
					size="lg"
					disabled={isSubmitting}
					onClick={onDone}
				>
					{t`Cancel`}
				</Button>
				<Button type="submit" size="lg" disabled={!ready || isSubmitting}>
					{t`Create network`}
				</Button>
			</DialogFooter>
		</form>
	);
}
