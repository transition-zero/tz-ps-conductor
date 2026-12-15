import { useLingui } from "@lingui/react/macro";
import { Link, useParams } from "@tanstack/react-router";
import { WorkflowEditorNotice } from "@/features/workflows/workflow-editor-notice";
import { cn } from "@/lib/utils";
import { buttonVariants } from "@/ui/button";

export function WorkflowNotFound() {
	const { t } = useLingui();
	const { project = "", workflow = "" } = useParams({ strict: false });
	return (
		<WorkflowEditorNotice>
			<h1 className="font-medium">{t`No workflow named ${workflow}`}</h1>
			<p className="text-sm text-foreground-secondary">{t`It may have been renamed.`}</p>
			<Link
				to="/projects/$project"
				params={{ project }}
				className={cn(buttonVariants({ variant: "outline" }), "mt-2")}
			>
				{t`Back to ${project}`}
			</Link>
		</WorkflowEditorNotice>
	);
}
