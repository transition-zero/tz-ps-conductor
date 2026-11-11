import { useQueryClient } from "@tanstack/react-query";
import type { Network } from "@tz-ps-composer/sdk/generated/model/network";
import { useState } from "react";
import { toast } from "sonner";
import { writeSeriesDraft } from "#/features/components/draft/store";
import { type TypeNames, typeNameOf } from "#/features/components/type-label";
import {
	UndoButton,
	type UndoHistory,
} from "#/features/components/undo-history";
import { useAppForm } from "#/features/forms/app-form";
import { plural } from "#/lib/format-number";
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
import { changedSeries, invalidCells, type SeriesDraft } from "./series-draft";
import {
	draftPatch,
	draftVersionText,
	seriesGroups,
} from "./series-draft-save";
import {
	SaveFooter,
	SaveProblems,
	SeriesWriteDialog,
	useSeriesPatch,
	VersionTextFields,
} from "./series-save";
import { trackSeriesWritten } from "./track-series";

const seriesCount = (count: number) => plural(count, "series", "series");

export function SeriesDraftBar({
	network,
	draft,
	typeNames,
	history,
}: {
	network: Network;
	draft: SeriesDraft;
	typeNames: TypeNames;
	history?: UndoHistory;
}) {
	const [open, setOpen] = useState<"save" | "discard">();
	const { project, name } = network;
	const count = changedSeries(draft).length;
	const stale =
		network.version_id != null && draft.baseVersion !== network.version_id;
	const invalid = invalidCells(draft) > 0;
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
					: "flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-warning-accent/40 border-b bg-warning-accent/10 px-5 py-2.5 text-sm"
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
					<Badge className="border-warning-accent/50 bg-warning-accent/10 font-semibold text-[11px] text-warning tracking-wide">
						DRAFT
					</Badge>
					<span className="font-medium">{seriesCount(count)} changed</span>
					<span className="text-muted-foreground">
						{byGroup} — runs and results use the last saved version
					</span>
				</>
			)}
			<div className="ms-auto flex items-center gap-2">
				{history !== undefined && <UndoButton history={history} />}
				<Button variant="outline" size="sm" onClick={() => setOpen("discard")}>
					Discard
				</Button>
				{stale ? (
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
			<SaveSeriesDraftDialog
				network={network}
				draft={draft}
				typeNames={typeNames}
				open={open === "save"}
				onOpenChange={(next) => setOpen(next ? "save" : undefined)}
			/>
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

// `title` names what the save is for, and `onSaved` takes the version the save leaves
// current.
export function SaveSeriesDraftDialog({
	network,
	draft,
	typeNames,
	open,
	onOpenChange,
	title,
	onSaved,
}: {
	network: Network;
	draft: SeriesDraft;
	typeNames: TypeNames;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	title?: string;
	onSaved?: (version: string) => void;
}) {
	return (
		<SeriesWriteDialog
			open={open}
			onOpenChange={onOpenChange}
			className="sm:max-w-lg"
		>
			{(body) => (
				<SaveDraft
					network={network}
					draft={draft}
					typeNames={typeNames}
					title={title}
					onSaved={onSaved}
					{...body}
				/>
			)}
		</SeriesWriteDialog>
	);
}

function SaveDraft({
	network,
	draft,
	typeNames,
	title = "Save the series draft",
	onSaved,
	onSubmittingChange,
	onDone,
}: {
	network: Network;
	draft: SeriesDraft;
	typeNames: TypeNames;
	title?: string;
	onSaved?: (version: string) => void;
	onSubmittingChange: (submitting: boolean) => void;
	onDone: () => void;
}) {
	const queryClient = useQueryClient();
	const { project, name } = network;
	const {
		begin,
		save,
		fail,
		reload,
		stale,
		setStale,
		problems,
		setProblems,
		refusal,
		clear,
	} = useSeriesPatch(network, draft.baseVersion);
	const auto = draftVersionText(draft, typeNames);

	const form = useAppForm({
		defaultValues: { version: { title: "", description: "" } },
		onSubmit: async ({ value: { version } }) => {
			begin();
			onSubmittingChange(true);
			try {
				const built = await draftPatch(queryClient, network, draft);
				if ("problems" in built) {
					setProblems(built.problems);
					return;
				}
				if ("stale" in built) {
					setStale(true);
					return;
				}
				const { outcome, written } = await save(built.patch, version);
				if (outcome === "refused") {
					return;
				}
				writeSeriesDraft(project, name, undefined);
				if (outcome === "unchanged") {
					toast("Nothing changed.");
				} else {
					trackSeriesWritten("series_edited", Object.keys(built.patch));
					toast.success(`Saved ${seriesCount(built.count)} to ${name}.`);
				}
				onDone();
				onSaved?.(written?.version_id ?? draft.baseVersion);
			} catch (error) {
				fail(error);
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
				<DialogTitle>{title}</DialogTitle>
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
					void reload().then(onDone);
				}}
				refusal={refusal.form}
				problems={problems}
			/>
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
