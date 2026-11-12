import { useLingui } from "@lingui/react/macro";
import { type Ref, useRef, useState } from "react";
import { type Post, SolveForm } from "@/features/runs/solve-dialog/solve-form";
import { Button } from "@/ui/button";
import { Dialog, DialogContent } from "@/ui/dialog";
import { PlayIcon } from "@/ui/icons";

export function SolveButton({
	ref,
	project,
	name,
}: {
	ref: Ref<HTMLButtonElement>;
	project: string;
	name: string;
}) {
	const { t } = useLingui();
	const [open, setOpen] = useState(false);
	const post = useRef<Post>({ key: crypto.randomUUID() });
	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				if (next || !post.current.posting) setOpen(next);
			}}
		>
			<Button ref={ref} onClick={() => setOpen(true)}>
				<PlayIcon className="fill-current" />
				{t`Solve`}
			</Button>
			<DialogContent className="sm:max-w-lg">
				<SolveForm
					project={project}
					name={name}
					post={post.current}
					onDone={() => setOpen(false)}
				/>
			</DialogContent>
		</Dialog>
	);
}
