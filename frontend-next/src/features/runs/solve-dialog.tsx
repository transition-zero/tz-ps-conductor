import { useNavigate } from "@tanstack/react-router";
import { useRef } from "react";
import { type Post, SolveForm } from "@/features/runs/solve-form";
import { Dialog, DialogContent } from "@/ui/dialog";

export function SolveDialog({
	open,
	onOpenChange,
	project,
	name,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	project: string;
	name: string;
}) {
	const post = useRef<Post>({ key: crypto.randomUUID() });
	const navigate = useNavigate();
	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				if (next || !post.current.posting) onOpenChange(next);
			}}
		>
			<DialogContent className="sm:max-w-110">
				<SolveForm
					project={project}
					name={name}
					post={post.current}
					onDone={() => onOpenChange(false)}
					onStarted={() => {
						onOpenChange(false);
						void navigate({
							to: "/projects/$project/networks/$name/solve",
							params: { project, name },
						});
					}}
				/>
			</DialogContent>
		</Dialog>
	);
}
