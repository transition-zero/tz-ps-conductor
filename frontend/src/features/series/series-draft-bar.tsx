import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { type TypeNames, typeNameOf } from "#/features/components/type-label";
import { useAppForm } from "#/features/forms/app-form";
import { problemSlug, readProblem } from "#/features/forms/problem";
import { useRefusal } from "#/features/forms/refusal";
import { plural } from "#/lib/format-number";
import type { Network } from "#/sdk/generated/model/network";
import { useUpdateNetworkSeries } from "#/sdk/generated/networks/networks";
import { Alert, AlertDescription, AlertTitle } from "#/ui/components/alert";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "#/ui/components/alert-dialog";
import { Badge } from "#/ui/components/badge";
import { Button } from "#/ui/components/button";
import {
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "#/ui/components/dialog";
import { readValue } from "./csv";
import { changedSeries, type SeriesDraft } from "./series-draft";
import {
	draftPatch,
	draftVersionText,
	seriesGroups,
} from "./series-draft-save";
import { writeSeriesDraft } from "./series-draft-store";
import {
	SaveFooter,
	SaveProblems,
	SeriesWriteDialog,
	type VersionText,
	VersionTextFields,
} from "./series-save";
import { ifMatch, settle } from "./series-write";

const seriesCount = (count: number) => plural(count, "series", "series");

export function SeriesDraftBar({
	network,
	draft,
	typeNames,
}: {
	network: Network;
	draft: SeriesDraft;
	typeNames: TypeNames;
}) {
	const [open, setOpen] = useState<"save" | "discard">();
	const { project, name } = network;
	const count = changedSeries(draft).length;
	const stale =
		network.version_id !== null && draft.baseVersion !== network.version_id;
	const invalid = changedSeries(draft).some(({ cells }) =>
		Object.values(cells).some((text) => readValue(text) === undefined),
	);
	const byGroup = seriesGroups(draft)
		.map(
			(group) =>
				`${typeNameOf(typeNames, group.type)} ${group.attribute} ×${group.components.length}`,
		)
		.join(" · ");

	return (
		<section
			aria-label="Series draft"
			className={
				stale
					? "flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-destructive/40 border-b bg-destructive/10 px-5 py-2.5 text-sm"
					: "flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-warning/40 border-b bg-warning/10 px-5 py-2.5 text-sm"
			}
		>
			{stale ? (
				<>
					<Badge variant="destructive" className="font-semibold text-[11px]">
						STALE
					</Badge>
					<span className="font-medium">{name} changed while you edited</span>
					<span className="text-muted-foreground">
						Keep your {seriesCount(count)} on the newer version: each edited
						cell replaces what it holds there.
					</span>
				</>
			) : (
				<>
					<Badge className="border-warning/50 bg-warning/20 font-semibold text-[11px] text-warning tracking-wide">
						DRAFT
					</Badge>
					<span className="font-medium">{seriesCount(count)} changed</span>
					<span className="text-muted-foreground">
						{byGroup} — runs and results use the last saved version
					</span>
				</>
			)}
			<div className="ms-auto flex items-center gap-2">
				<Button variant="outline" size="sm" onClick={() => setOpen("discard")}>
					Discard
				</Button>
				{stale && network.version_id !== null ? (
					<Button
						size="sm"
						onClick={() =>
							writeSeriesDraft(project, name, {
								...draft,
								baseVersion: network.version_id ?? draft.baseVersion,
							})
						}
					>
						Keep my changes
					</Button>
				) : (
					<Button size="sm" disabled={invalid} onClick={() => setOpen("save")}>
						Save as version…
					</Button>
				)}
			</div>
			<SeriesWriteDialog
				open={open === "save"}
				onOpenChange={(next) => setOpen(next ? "save" : undefined)}
				className="sm:max-w-lg"
			>
				{(body) => (
					<SaveDraft
						network={network}
						draft={draft}
						typeNames={typeNames}
						{...body}
					/>
				)}
			</SeriesWriteDialog>
			<AlertDialog
				open={open === "discard"}
				onOpenChange={(next) => setOpen(next ? "discard" : undefined)}
			>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>Discard the series draft?</AlertDialogTitle>
						<AlertDialogDescription>
							Your edits to {seriesCount(count)} of {name} are lost. The saved
							version stays as it is.
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel>Keep editing</AlertDialogCancel>
						<AlertDialogAction
							variant="destructive"
							onClick={() => writeSeriesDraft(project, name, undefined)}
						>
							Discard changes
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</section>
	);
}

// `Type.component.attribute`, with the type's singular name.
function columnMessages(error: unknown): string[] {
	return (readProblem(error)?.errors ?? []).flatMap(({ location, message }) => {
		const parts = location.split(".");
		if (parts.length < 3 || /^(body|query)$/.test(parts[0] ?? "")) {
			return [];
		}
		const component = parts.slice(1, -1).join(".");
		return [`${component} ${parts.at(-1)}: ${message}`];
	});
}

function SaveDraft({
	network,
	draft,
	typeNames,
	onSubmittingChange,
	onDone,
}: {
	network: Network;
	draft: SeriesDraft;
	typeNames: TypeNames;
	onSubmittingChange: (submitting: boolean) => void;
	onDone: () => void;
}) {
	const queryClient = useQueryClient();
	const { project, name } = network;
	const [stale, setStale] = useState(false);
	const [problems, setProblems] = useState<string[]>([]);
	const { refusal, reset, refuse, clear } = useRefusal<keyof VersionText>();
	const update = useUpdateNetworkSeries({
		request: { headers: ifMatch(draft.baseVersion) },
	});
	const auto = draftVersionText(draft, typeNames);

	const form = useAppForm({
		defaultValues: { version: { title: "", description: "" } },
		onSubmit: async ({ value: { version } }) => {
			reset();
			setStale(false);
			setProblems([]);
			onSubmittingChange(true);
			try {
				const built = await draftPatch(queryClient, network, draft);
				if ("problems" in built) {
					setProblems(built.problems);
					return;
				}
				if (built.count > 0) {
					await update.mutateAsync({
						project,
						name,
						data: built.patch,
						params: {
							title: version.title.trim() || undefined,
							description: version.description.trim() || undefined,
						},
					});
					await settle(queryClient, network);
				}
				writeSeriesDraft(project, name, undefined);
				if (built.count === 0) {
					toast(
						"Nothing to save: the edited series hold these values already.",
					);
				} else {
					toast.success(`Saved ${seriesCount(built.count)} to ${name}.`);
				}
				onDone();
			} catch (error) {
				const problem = readProblem(error);
				const slug = problem === undefined ? undefined : problemSlug(problem);
				if (slug === "precondition-failed" || slug === "version-conflict") {
					setStale(true);
				} else {
					setProblems(columnMessages(error));
					refuse(error, ["title", "description"]);
				}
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
			className="grid gap-4"
		>
			<DialogHeader>
				<DialogTitle>Save the series draft</DialogTitle>
				<DialogDescription>
					Saves {seriesCount(changedSeries(draft).length)} as one new version of{" "}
					{name}.
				</DialogDescription>
			</DialogHeader>
			<ul aria-label="Series to save" className="flex flex-col gap-1 text-sm">
				{seriesGroups(draft).map((group) => (
					<li key={`${group.type}.${group.attribute}`}>
						<span className="font-medium">
							{typeNameOf(typeNames, group.type)} {group.attribute}
						</span>
						<span className="text-muted-foreground">
							{" "}
							· {group.components.join(", ")}
						</span>
					</li>
				))}
			</ul>
			<SaveProblems
				name={name}
				stale={stale}
				onReload={() => {
					void settle(queryClient, network).then(onDone);
				}}
				refusal={problems.length > 0 ? undefined : refusal.form}
			/>
			{problems.length > 0 && (
				<Alert variant="destructive">
					<AlertTitle>Could not save the series.</AlertTitle>
					<AlertDescription>
						<ul>
							{problems.map((problem) => (
								<li key={problem}>{problem}</li>
							))}
						</ul>
					</AlertDescription>
				</Alert>
			)}
			<VersionTextFields
				form={form}
				fields="version"
				idPrefix="series-draft"
				auto={auto}
				refusal={refusal}
				onEdit={clear}
			/>
			<form.Subscribe selector={(state) => state.isSubmitting}>
				{(submitting) => (
					<SaveFooter submitting={submitting} ready onCancel={onDone} />
				)}
			</form.Subscribe>
		</form>
	);
}
