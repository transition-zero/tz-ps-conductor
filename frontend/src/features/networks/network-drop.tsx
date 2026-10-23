import { useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { ProjectsBoundary } from "#/features/explorer/projects-boundary";
import { toastProblem } from "#/features/forms/problem";
import { projectLabel } from "#/features/projects/reserved-project";
import { ProjectPickerList } from "#/features/shell/project-picker";
import { useWindowDropHandler } from "#/features/shell/window-drop";
import { plural } from "#/lib/format-number";
import type { NetworkImport } from "#/sdk/generated/model/networkImport";
import { getListFrameworksQueryOptions } from "#/sdk/generated/registry/registry";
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
	fileProblem,
	freshNetworkNames,
	preselectFramework,
	stemName,
} from "./network-import";
import { NewNetworkDialog } from "./new-network-dialog";

interface Choosing {
	project: string;
	file: File;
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

// The window's default drop. On a project page, one .nc file becomes a new network in
// that project and the person stays on the page, and a folder or several files open the
// folder import there. Above a project, the person first chooses the project. On a
// network page or below, nothing is imported.
export function NetworkDrop() {
	const scope = useDropScope();
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const [choosing, setChoosing] = useState<Choosing | undefined>(undefined);
	const [open, setOpen] = useState(false);
	const [asking, setAsking] = useState<FileDrop | undefined>(undefined);

	const choose = (next: Choosing) => {
		setChoosing(next);
		setOpen(true);
	};

	const importFile = async (project: string, file: File) => {
		let names: string[];
		let framework: string | undefined;
		try {
			const [listed, installed] = await Promise.all([
				freshNetworkNames(queryClient, project),
				queryClient.ensureQueryData(getListFrameworksQueryOptions()),
			]);
			names = listed;
			framework = preselectFramework(installed.items.map((item) => item.name));
		} catch (error) {
			toastProblem(error, `Could not import ${file.name}. Try again.`);
			return;
		}
		if (framework === undefined) {
			choose({ project, file });
			return;
		}
		await importInBackground(
			{ project, file, name: stemName(file, names), framework },
			{
				queryClient,
				openNetwork: (imported: NetworkImport) =>
					void navigate({
						to: "/projects/$project/networks/$name",
						params: { project: imported.project, name: imported.name },
						state: (previous) => ({ ...previous, imported }),
					}),
				chooseFramework: () => choose({ project, file }),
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

	const take = (dropped: FileDrop) => {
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
		const problem = several ? undefined : fileProblem(file);
		if (problem !== undefined) {
			toast.error(`Could not import ${file.name}.`, { description: problem });
			return;
		}
		if (scope.kind === "project") {
			importInto(scope.project, dropped);
		} else {
			setAsking(dropped);
		}
	};

	useWindowDropHandler({
		label:
			scope.kind === "network" ? (
				"To import .nc files as new networks, drop them on a project page or on Projects"
			) : (
				<>
					Drop .nc files or a folder to import them as new networks in{" "}
					{scope.kind === "project" ? (
						<span className="rounded-md border bg-background px-1.5 py-0.5 font-medium">
							{projectLabel(scope.project)}
						</span>
					) : (
						"a project you choose"
					)}
				</>
			),
		accept: [".nc"],
		onDrop: take,
	});

	return (
		<>
			<ChooseProjectDialog
				dropped={asking}
				onPick={(project) => {
					const dropped = asking;
					setAsking(undefined);
					if (dropped !== undefined) {
						importInto(project, dropped);
					}
				}}
				onCancel={() => setAsking(undefined)}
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
	onPick,
	onCancel,
}: {
	dropped: FileDrop | undefined;
	onPick: (project: string) => void;
	onCancel: () => void;
}) {
	const [file] = dropped?.files ?? [];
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
				<DialogHeader>
					<DialogTitle>Import into which project?</DialogTitle>
					<DialogDescription>
						{dropped === undefined || isSeveral(dropped) || file === undefined
							? "The .nc files go to the import list of the project you choose."
							: `${file.name} becomes a new network in the project you choose.`}
					</DialogDescription>
				</DialogHeader>
				<div className="rounded-md border">
					<ProjectsBoundary fallback={<Skeleton className="m-2 h-8" />}>
						<ProjectPickerList current="" onPick={onPick} />
					</ProjectsBoundary>
				</div>
				<DialogFooter>
					<Button type="button" variant="outline" onClick={onCancel}>
						Cancel
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
