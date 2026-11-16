import { PlusIcon } from "@phosphor-icons/react";
import { Link } from "@tanstack/react-router";
import { buttonVariants } from "#/ui/components/button";

export function NewWorkflowButton({ project }: { project: string }) {
	return (
		<Link
			to="/projects/$project/workflows/new"
			params={{ project }}
			className={buttonVariants({ variant: "outline", size: "lg" })}
		>
			<PlusIcon />
			New workflow
		</Link>
	);
}
