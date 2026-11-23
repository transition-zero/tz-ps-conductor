import { useLingui } from "@lingui/react/macro";
import { useForm, useStore } from "@tanstack/react-form";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ApiError } from "@tz-ps-conductor/sdk/client";
import {
	getListNetworksQueryKey,
	useCreateNetwork,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { useEffect, useRef, useState } from "react";
import { nameRefusal, nextNewName } from "@/features/forms/names";
import { NetworkDestinationFields } from "@/features/networks/network-destination-fields";
import { TimeAxisFields } from "@/features/networks/time-axis/time-axis-fields";
import {
	defaultTimeAxis,
	timeAxisProblem,
	timeAxisTimesteps,
} from "@/features/networks/time-axis/utils";
import { useNetworkDestination } from "@/features/networks/use-network-destination";
import { useNewNetwork } from "@/features/networks/use-new-network";
import { useRefreshLists } from "@/features/projects/use-refresh-lists";
import { problemOf } from "@/lib/errors";
import { Button } from "@/ui/button";
import {
	Dialog,
	DialogContent,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/ui/dialog";
import { FieldError } from "@/ui/field";
import { PlusIcon } from "@/ui/icons";
import { Input } from "@/ui/input";
import { Label } from "@/ui/label";
import { Textarea } from "@/ui/textarea";

export function NewBlankNetworkDialog() {
	const open = useNewNetwork((state) => state.dialog === "blank");
	const project = useNewNetwork((state) => state.project);
	const close = useNewNetwork((state) => state.close);
	const [submitting, setSubmitting] = useState(false);
	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				if (!next && !submitting) close();
			}}
		>
			<DialogContent className="sm:max-w-130" showCloseButton={!submitting}>
				<NewBlankNetworkForm
					initialProject={project}
					onSubmittingChange={setSubmitting}
					onDone={close}
				/>
			</DialogContent>
		</Dialog>
	);
}

function NewBlankNetworkForm({
	initialProject,
	onSubmittingChange,
	onDone,
}: {
	initialProject?: string;
	onSubmittingChange: (submitting: boolean) => void;
	onDone: () => void;
}) {
	const { t } = useLingui();
	const refreshLists = useRefreshLists();
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const createNetwork = useCreateNetwork();
	const destination = useNetworkDestination(initialProject);
	const [descriptionOpen, setDescriptionOpen] = useState(false);
	const [takenNetwork, setTakenNetwork] = useState<{
		project: string;
		name: string;
	}>();
	const [problem, setProblem] = useState<string>();

	const form = useForm({
		defaultValues: {
			name: "",
			description: "",
			axis: defaultTimeAxis(),
		},
		onSubmit: async ({ value }) => {
			setProblem(undefined);
			setTakenNetwork(undefined);
			onSubmittingChange(true);
			const name = value.name.trim();
			let project = destination.form.state.values.project;
			try {
				const ensured = await destination.ensureProject(setProblem);
				if (ensured === undefined) return;
				project = ensured;
				const description = value.description.trim();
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
				await queryClient.cancelQueries({
					queryKey: getListNetworksQueryKey(project),
				});
				onDone();
				void refreshLists();
				void navigate({
					to: "/projects/$project/networks/$name",
					params: { project: created.project, name: created.name },
				});
			} catch (error) {
				if (error instanceof ApiError && error.status === 409) {
					setTakenNetwork({ project, name });
					void refreshLists();
				} else
					setProblem(
						problemOf(error)?.detail ??
							t`Could not create the network. Try again.`,
					);
			} finally {
				onSubmittingChange(false);
			}
		},
	});

	const values = useStore(form.store, (state) => state.values);
	const isSubmitting = useStore(form.store, (state) => state.isSubmitting);

	const nameInput = useRef<HTMLInputElement>(null);
	const nameIsSuggested = useStore(
		form.store,
		(state) => !state.fieldMeta.name?.isDirty,
	);
	const nameSelected = useRef(false);
	useEffect(() => {
		if (nameSelected.current || !nameIsSuggested || values.name === "") return;
		nameSelected.current = true;
		nameInput.current?.select();
	}, [nameIsSuggested, values.name]);

	const { networkNames, networksSettled } = destination;
	const nameSuggestion = nextNewName(t`Network`, networkNames);
	useEffect(() => {
		if (networksSettled && !form.getFieldMeta("name")?.isDirty)
			form.setFieldValue("name", nameSuggestion, { dontUpdateMeta: true });
	}, [form, networksSettled, nameSuggestion]);

	const nameTaken = t`A network of that name is already in this project.`;
	const nameError =
		nameRefusal(values.name, networkNames, nameTaken) ??
		(takenNetwork?.project === destination.values.project &&
		takenNetwork.name === values.name.trim()
			? nameTaken
			: undefined);
	const shownProblem = problem ?? destination.loadProblem;

	const ready =
		destination.ready &&
		values.name.trim() !== "" &&
		nameError === undefined &&
		timeAxisProblem(values.axis) === undefined;
	const submit = () => {
		if (ready && !isSubmitting) void form.handleSubmit();
	};

	return (
		<form
			noValidate
			onSubmit={(event) => {
				event.preventDefault();
				submit();
			}}
			className="grid gap-4"
		>
			<DialogHeader>
				<DialogTitle>{t`New blank network`}</DialogTitle>
			</DialogHeader>
			{shownProblem !== undefined && (
				<p
					role="alert"
					className="rounded-sm border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive"
				>
					{shownProblem}
				</p>
			)}
			<form.Field name="name">
				{(field) => (
					<div className="grid gap-1.5">
						<Label htmlFor="new-network-name">{t`Name`}</Label>
						<Input
							id="new-network-name"
							ref={nameInput}
							required
							autoFocus
							value={field.state.value}
							aria-invalid={nameError !== undefined}
							aria-describedby={
								nameError ? "new-network-name-error" : undefined
							}
							onFocus={(event) => event.currentTarget.select()}
							onBlur={field.handleBlur}
							onChange={(event) => field.handleChange(event.target.value)}
						/>
						{nameError !== undefined && (
							<FieldError id="new-network-name-error" className="text-xs">
								{nameError}
							</FieldError>
						)}
					</div>
				)}
			</form.Field>
			{descriptionOpen ? (
				<form.Field name="description">
					{(field) => (
						<div className="grid gap-1.5">
							<Label htmlFor="new-network-description">{t`Description`}</Label>
							<Textarea
								id="new-network-description"
								autoFocus
								rows={3}
								value={field.state.value}
								onBlur={field.handleBlur}
								onChange={(event) => field.handleChange(event.target.value)}
							/>
						</div>
					)}
				</form.Field>
			) : (
				<Button
					type="button"
					variant="ghost"
					size="sm"
					className="-mt-1 w-fit text-foreground-secondary"
					onClick={() => setDescriptionOpen(true)}
				>
					<PlusIcon />
					{t`Add description`}
				</Button>
			)}
			<NetworkDestinationFields destination={destination} />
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
					variant="ghost"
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
