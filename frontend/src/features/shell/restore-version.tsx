import { useLingui } from "@lingui/react/macro";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { TakeOverButton } from "@/features/drafts/take-over-button";
import { useDraftAccessOf } from "@/features/drafts/use-draft-access-of";
import { useRestoreVersion } from "@/features/networks/use-restore-version";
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
	const access = useDraftAccessOf({ project, name });
	const wrote = useRestoreVersion((state) => state.wrote);
	const seen = useRef(wrote);
	useEffect(() => {
		const settled = wrote !== seen.current;
		seen.current = wrote;
		if (
			settled &&
			wrote?.origin === "tab-bar" &&
			wrote.project === project &&
			wrote.name === name
		)
			void navigate({
				to: "/projects/$project/networks/$name",
				params: { project, name },
			});
	});
	return (
		<>
			{access === "reader" && (
				<TakeOverButton project={project} name={name} from="restore_bar" />
			)}
			<Button
				disabled={access === "reader" || access === "pending"}
				onClick={() =>
					useRestoreVersion
						.getState()
						.open({ project, name, version, origin: "tab-bar" })
				}
			>
				<RotateCcwIcon />
				{t`Restore this version…`}
			</Button>
		</>
	);
}
