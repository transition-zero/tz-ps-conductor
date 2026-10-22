import { useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { toastProblem } from "#/features/forms/problem";
import {
	projectLabel,
	RESERVED_PROJECT,
} from "#/features/projects/reserved-project";
import { useWindowDropHandler } from "#/features/shell/window-drop";
import type { NetworkImport } from "#/sdk/generated/model/networkImport";
import { getListFrameworksQueryOptions } from "#/sdk/generated/registry/registry";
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

// The window's default drop: one .nc file becomes a new network in the open project,
// else in <No Project>, and the person stays on the page. A folder or several files
// open the folder import there.
export function NetworkDrop() {
	const { project = RESERVED_PROJECT } = useParams({ strict: false });
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const [choosing, setChoosing] = useState<Choosing | undefined>(undefined);
	const [open, setOpen] = useState(false);

	const choose = (next: Choosing) => {
		setChoosing(next);
		setOpen(true);
	};

	const importDrop = async ({ files, entries }: FileDrop) => {
		const [file] = files;
		if (file === undefined) {
			return;
		}
		if (files.length > 1 || entries.some((entry) => entry.isDirectory)) {
			openImportNetworks(project, { kind: "dropped", entries });
			return;
		}
		const problem = fileProblem(file);
		if (problem !== undefined) {
			toast.error(`Could not import ${file.name}.`, { description: problem });
			return;
		}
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

	useWindowDropHandler({
		label: (
			<>
				Drop .nc files or a folder to import them as new networks in{" "}
				<span className="rounded-md border bg-background px-1.5 py-0.5 font-medium">
					{projectLabel(project)}
				</span>
			</>
		),
		accept: [".nc"],
		onDrop: (drop) => void importDrop(drop),
	});

	return choosing === undefined ? null : (
		<NewNetworkDialog
			project={choosing.project}
			file={choosing.file}
			open={open}
			onOpenChange={setOpen}
		/>
	);
}
