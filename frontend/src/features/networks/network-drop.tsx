import { PlusIcon, WarningIcon } from "@phosphor-icons/react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams } from "@tanstack/react-router";
import type { NetworkImport } from "@tz-ps-composer/sdk/generated/model/networkImport";
import { useState } from "react";
import { toast } from "sonner";
import {
	importableOf,
	readNetworkFileFormats,
} from "#/features/capabilities/capabilities";
import { ProjectsBoundary } from "#/features/explorer/projects-boundary";
import { readProblem, toastProblem } from "#/features/forms/problem";
import { NewProjectDialog } from "#/features/projects/new-project-dialog";
import {
	isReservedProject,
	projectLabel,
	RESERVED_PROJECT,
} from "#/features/projects/reserved-project";
import { ProjectPickerList } from "#/features/shell/project-picker";
import { useWindowDropHandler } from "#/features/shell/window-drop";
import { plural } from "#/lib/format-number";
import { Alert, AlertTitle } from "#/ui/components/alert";
import { Button } from "#/ui/components/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "#/ui/components/dialog";
import { Skeleton } from "#/ui/components/skeleton";
import type { FileDrop } from "#/ui/hooks/use-file-drop";
import { openImportNetworks } from "./import-networks-opener";
import { importInBackground } from "./import-toasts";
import {
	FORMATS_NOT_READ,
	fileProblem,
	formatsOf,
	freshNetworkNames,
	preselectFormat,
	stemName,
} from "./network-import";
import { NewNetworkDialog } from "./new-network-dialog";

interface Choosing {
	project: string;
	file: File;
}

type AskingStep = "pick" | "warn" | "create";

interface Asking {
	dropped: FileDrop;
	step: AskingStep;
}

type DropScope =
	| { kind: "project"; project: string }
	| { kind: "above" }
	| { kind: "network" };

function useDropScope(): DropScope {
	const { project, name, id } = useParams({ strict: false });
	if (name !== undefined || id !== undefined) {
		return { kind: "network" };
	}
	return project === undefined
		? { kind: "above" }
		: { kind: "project", project };
}

function isSeveral({ files, entries }: FileDrop): boolean {
	return files.length > 1 || entries.some((entry) => entry.isDirectory);
}

// The window's default drop. On a project page, one network file becomes a new network in
// that project and the person stays on the page, and a folder or several files open the
// folder import there. Above a project, the person first chooses the project. On a
// network page or below, nothing is imported.
export function NetworkDrop() {
	const scope = useDropScope();
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const [choosing, setChoosing] = useState<Choosing | undefined>(undefined);
	const [open, setOpen] = useState(false);
	const [asking, setAsking] = useState<Asking | undefined>(undefined);

	const choose = (next: Choosing) => {
		setChoosing(next);
		setOpen(true);
	};

	const importFile = async (project: string, file: File) => {
		let names: string[];
		let format: string | undefined;
		try {
			const [listed, formats] = await Promise.all([
				freshNetworkNames(queryClient, project),
				readNetworkFileFormats(queryClient),
			]);
			names = listed;
			format = preselectFormat(formatsOf(file, importableOf(formats)));
		} catch (error) {
			toastProblem(error, `Could not import ${file.name}. Try again.`);
			return;
		}
		if (format === undefined) {
			choose({ project, file });
			return;
		}
		await importInBackground(
			{ project, file, name: stemName(file, names), format },
			{
				queryClient,
				openNetwork: (imported: NetworkImport) =>
					void navigate({
						to: "/projects/$project/networks/$name",
						params: { project: imported.project, name: imported.name },
						state: (previous) => ({ ...previous, imported }),
					}),
				chooseFormat: () => choose({ project, file }),
			},
		);
	};

	const importInto = (project: string, dropped: FileDrop) => {
		const [file] = dropped.files;
		if (isSeveral(dropped)) {
			openImportNetworks(project, {
				kind: "dropped",
				entries: dropped.entries,
			});
		} else if (file !== undefined) {
			void importFile(project, file);
		}
	};

	const take = async (dropped: FileDrop) => {
		const [file] = dropped.files;
		if (file === undefined) {
			return;
		}
		const several = isSeveral(dropped);
		if (scope.kind === "network") {
			const what = several ? plural(dropped.files.length, "item") : file.name;
			toast.error(`Could not import ${what}.`, {
				description:
					"To import a new network, drop it on a project page or on Projects.",
			});
			return;
		}
		const problem = several ? undefined : await fileRefusal(file);
		if (problem !== undefined) {
			toast.error(`Could not import ${file.name}.`, { description: problem });
			return;
		}
		if (scope.kind === "project") {
			importInto(scope.project, dropped);
		} else {
			setAsking({ dropped, step: "pick" });
		}
	};

	const fileRefusal = async (file: File): Promise<string | undefined> => {
		try {
			return fileProblem(file, await readNetworkFileFormats(queryClient));
		} catch (error) {
			return readProblem(error)?.detail ?? `${FORMATS_NOT_READ} Try again.`;
		}
	};

	const pick = (project: string) => {
		setAsking(undefined);
		if (asking !== undefined) {
			importInto(project, asking.dropped);
		}
	};

	useWindowDropHandler({
		label:
			scope.kind === "network" ? (
				"To import network files as new networks, drop them on a project page or on Projects"
			) : (
				<>
					Drop network files or a folder to import them as new networks in{" "}
					{scope.kind === "project" ? (
						<span className="rounded-md border bg-background px-1.5 py-0.5 font-medium">
							{projectLabel(scope.project)}
						</span>
					) : (
						"a project you choose"
					)}
				</>
			),
		// The formats the server imports are read at the drop, and `take` checks the file.
		accept: undefined,
		onDrop: (dropped) => void take(dropped),
	});

	return (
		<>
			<ChooseProjectDialog
				dropped={asking?.step === "create" ? undefined : asking?.dropped}
				warning={asking?.step === "warn"}
				onPick={pick}
				onStep={(step) =>
					setAsking((current) => current && { ...current, step })
				}
				onCancel={() => setAsking(undefined)}
			/>
			<NewProjectDialog
				open={asking?.step === "create"}
				onOpenChange={(next) => {
					if (!next) {
						setAsking((current) => current && { ...current, step: "pick" });
					}
				}}
				onCreated={pick}
			/>
			{choosing !== undefined && (
				<NewNetworkDialog
					project={choosing.project}
					file={choosing.file}
					open={open}
					onOpenChange={setOpen}
				/>
			)}
		</>
	);
}

function ChooseProjectDialog({
	dropped,
	warning,
	onPick,
	onStep,
	onCancel,
}: {
	dropped: FileDrop | undefined;
	warning: boolean;
	onPick: (project: string) => void;
	onStep: (step: AskingStep) => void;
	onCancel: () => void;
}) {
	const [file] = dropped?.files ?? [];
	const several =
		dropped === undefined || isSeveral(dropped) || file === undefined;
	return (
		<Dialog
			open={dropped !== undefined}
			onOpenChange={(next) => {
				if (!next) {
					onCancel();
				}
			}}
		>
			<DialogContent className="sm:max-w-md">
				{warning ? (
					<>
						<DialogHeader>
							<DialogTitle>
								Import into {projectLabel(RESERVED_PROJECT)}?
							</DialogTitle>
						</DialogHeader>
						<Alert className="text-warning">
							<WarningIcon className="text-warning-accent" />
							<AlertTitle>
								{several
									? "The imported networks will not be in a project."
									: "The imported network will not be in a project."}
							</AlertTitle>
						</Alert>
						<DialogFooter>
							<Button
								type="button"
								variant="outline"
								className="sm:me-auto"
								onClick={() => onStep("pick")}
							>
								Back
							</Button>
							<Button
								type="button"
								variant="outline"
								onClick={() => onStep("create")}
							>
								<PlusIcon />
								New project
							</Button>
							<Button type="button" onClick={() => onPick(RESERVED_PROJECT)}>
								Import
							</Button>
						</DialogFooter>
					</>
				) : (
					<>
						<DialogHeader>
							<DialogTitle>Import into which project?</DialogTitle>
							<DialogDescription>
								{several
									? "The files go to the import list of the project you choose."
									: `${file.name} becomes a new network in the project you choose.`}
							</DialogDescription>
						</DialogHeader>
						<div className="rounded-md border">
							<ProjectsBoundary fallback={<Skeleton className="m-2 h-8" />}>
								<ProjectPickerList
									current=""
									onPick={(project) =>
										isReservedProject(project)
											? onStep("warn")
											: onPick(project)
									}
									onCreate={() => onStep("create")}
									reservedLast
								/>
							</ProjectsBoundary>
						</div>
						<DialogFooter>
							<Button type="button" variant="outline" onClick={onCancel}>
								Cancel
							</Button>
						</DialogFooter>
					</>
				)}
			</DialogContent>
		</Dialog>
	);
}
