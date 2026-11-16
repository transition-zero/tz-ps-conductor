import { PlusIcon } from "@phosphor-icons/react";
import { Link } from "@tanstack/react-router";
import { buttonVariants } from "#/ui/components/button";

export function NewWorkflowButton({
	project,
	size = "lg",
}: {
	project: string;
	size?: "lg" | "sm";
}) {
	return (
		<Link
			to="/projects/$project/workflows/new"
			params={{ project }}
			className={buttonVariants({ variant: "outline", size })}
		>
			<PlusIcon />
			New workflow
		</Link>
	);
}
