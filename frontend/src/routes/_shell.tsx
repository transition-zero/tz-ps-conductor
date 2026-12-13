import { createFileRoute, Outlet } from "@tanstack/react-router";
import { DiscardDraftDialog } from "@/features/drafts/discard-draft-dialog";
import { ReapplyDraftDialog } from "@/features/drafts/reapply-draft-dialog";
import { SaveVersionDialog } from "@/features/drafts/save-version-dialog";
import { ComponentInspector } from "@/features/inspector/component-inspector";
import { ExportTrackers } from "@/features/networks/export-trackers";
import { MakeCopyDialog } from "@/features/networks/make-copy-dialog";
import { NewNetworkDialog } from "@/features/networks/new-network-dialog";
import { RestoreVersionDialog } from "@/features/networks/restore-version-dialog";
import { NewProjectDialog } from "@/features/projects/new-project-dialog";
import { ProjectMenuDialogs } from "@/features/projects/project-menu";
import { CancelSolve } from "@/features/runs/cancel-solve";
import { ErrorPageWindow } from "@/features/shell/error-page";
import { ShellFrame } from "@/features/shell/shell-frame";
import { ShellNotFound } from "@/features/shell/shell-not-found";
import { CustomStatisticPanel } from "@/features/statistics/custom-statistic-panel";
import { DeleteCustomStatisticDialog } from "@/features/statistics/delete-custom-statistic-dialog";
import { WelcomeDialog } from "@/features/welcome/welcome-dialog";
import { NewWorkflowDialog } from "@/features/workflows/new-workflow-dialog";
import { WorkflowMakeCopyDialog } from "@/features/workflows/workflow-make-copy-dialog";
import { WorkflowRenameDialog } from "@/features/workflows/workflow-rename-dialog";
import { WorkflowRenameListener } from "@/features/workflows/workflow-rename-listener";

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
			<NewNetworkDialog />
			<RestoreVersionDialog />
			<NewProjectDialog />
			<NewWorkflowDialog />
			<WorkflowRenameDialog />
			<WorkflowMakeCopyDialog />
			<WorkflowRenameListener />
			<ProjectMenuDialogs />
			<ComponentInspector />
			<CancelSolve />
			<ExportTrackers />
			<CustomStatisticPanel />
			<DeleteCustomStatisticDialog />
			<WelcomeDialog />
		</ShellFrame>
	),
	errorComponent: ErrorPageWindow,
	notFoundComponent: () => (
		<ShellFrame>
			<ShellNotFound />
			<ExportTrackers />
			<NewNetworkDialog />
			<NewProjectDialog />
			<NewWorkflowDialog />
		</ShellFrame>
	),
});
