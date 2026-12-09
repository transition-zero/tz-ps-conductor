import { useLingui } from "@lingui/react/macro";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { TakeOverButton } from "@/features/drafts/take-over-button";
import { useDraftAccessOf } from "@/features/drafts/use-draft-access-of";
import { RestoreVersionDialog } from "@/features/networks/restore-version-dialog";
import { Button } from "@/ui/button";
import { RotateCcwIcon } from "@/ui/icons";

export function RestoreVersion({
	project,
	name,
	version,
}: {
	project: string;
	name: string;
	version: string;
}) {
	const { t } = useLingui();
	const navigate = useNavigate();
	const [open, setOpen] = useState(false);
	const access = useDraftAccessOf({ project, name });

	return (
		<>
			{access === "reader" && <TakeOverButton project={project} name={name} />}
			<Button
				disabled={access === "reader" || access === "pending"}
				onClick={() => setOpen(true)}
			>
				<RotateCcwIcon />
				{t`Restore this version…`}
			</Button>
			<RestoreVersionDialog
				target={open ? { project, name, version } : null}
				onClose={() => setOpen(false)}
				// The restored version is the current one, so this tab leaves the earlier
				// version it was browsing.
				onRestored={() =>
					void navigate({
						to: "/projects/$project/networks/$name",
						params: { project, name },
					})
				}
			/>
		</>
	);
}
