import { Trans, useLingui } from "@lingui/react/macro";
import { useNetworkFileDrop } from "@/features/networks/use-network-file-drop";
import { useWindowDropHandler } from "@/features/shell/use-window-drop-handler";
import {
	WindowDropLine,
	WindowDropNote,
	WindowDropTag,
	WindowDropTitle,
} from "@/features/shell/window-drop";
import { FolderIcon } from "@/ui/icons";

/** Takes a `.nc` that no deeper handler accepts. */
export function NetworkFileDrop() {
	const { guides, off, project, drop } = useNetworkFileDrop();
	useWindowDropHandler({
		label: guides ? (
			<NetworkFileDropLabel
				place={project === undefined ? { kind: "anywhere" } : { project }}
			/>
		) : undefined,
		accept: [".nc"],
		off,
		onDrop: drop,
	});
	return null;
}

export type NetworkFileDropPlace =
	| { kind: "anywhere" }
	| { kind: "dialog" }
	| { project: string };

export function NetworkFileDropLabel({
	place,
}: {
	place: NetworkFileDropPlace;
}) {
	const { t } = useLingui();
	return (
		<>
			<WindowDropTitle>{t`Drop to import networks`}</WindowDropTitle>
			{"project" in place ? (
				<WindowDropLine>
					{/* biome-ignore-start lint/style/noJsxLiterals: the message holds markup, so it is a Trans */}
					<Trans>
						Each file becomes a new network in{" "}
						<WindowDropTag>
							<FolderIcon className="size-3.5" />
							{place.project}
						</WindowDropTag>
					</Trans>
					{/* biome-ignore-end lint/style/noJsxLiterals: the message holds markup, so it is a Trans */}
				</WindowDropLine>
			) : (
				<WindowDropLine>
					{place.kind === "dialog"
						? t`It opens in the Import file tab, keeping the project you chose`
						: t`You choose its name and project next`}
				</WindowDropLine>
			)}
			<WindowDropNote>{t`PyPSA netCDF (.nc) files`}</WindowDropNote>
		</>
	);
}
