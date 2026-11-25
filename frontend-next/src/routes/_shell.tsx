import { createFileRoute, Outlet } from "@tanstack/react-router";
import { DiscardDraftDialog } from "@/features/drafts/discard-draft-dialog";
import { ReapplyDraftDialog } from "@/features/drafts/reapply-draft-dialog";
import { SaveVersionDialog } from "@/features/drafts/save-version-dialog";
import { ComponentInspector } from "@/features/inspector/component-inspector";
import { CopyNetworkPicker } from "@/features/networks/copy-network-picker";
import { ImportNetworkDialog } from "@/features/networks/import-network-dialog";
import { MakeCopyDialog } from "@/features/networks/make-copy-dialog";
import { NewBlankNetworkDialog } from "@/features/networks/new-blank-network-dialog";
import { NewProjectDialog } from "@/features/projects/new-project-dialog";
import { ProjectMenuDialogs } from "@/features/projects/project-menu";
import { ShellFrame } from "@/features/shell/shell-frame";
import { ShellNotFound } from "@/features/shell/shell-not-found";

// The router draws a not-found in place of this route's component, so it draws the
// frame again around it.
export const Route = createFileRoute("/_shell")({
	component: () => (
		<ShellFrame>
			<Outlet />
			<MakeCopyDialog />
			<DiscardDraftDialog />
			<SaveVersionDialog />
			<ReapplyDraftDialog />
			<NewBlankNetworkDialog />
			<CopyNetworkPicker />
			<ImportNetworkDialog />
			<NewProjectDialog />
			<ProjectMenuDialogs />
			<ComponentInspector />
		</ShellFrame>
	),
	notFoundComponent: () => (
		<ShellFrame>
			<ShellNotFound />
			<NewBlankNetworkDialog />
			<ImportNetworkDialog />
			<NewProjectDialog />
		</ShellFrame>
	),
});
