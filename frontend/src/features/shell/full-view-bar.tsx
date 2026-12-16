import { useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import type { RefObject } from "react";
import { TooltipButton } from "@/components/tooltip-button";
import { DraftHeaderControls } from "@/features/drafts/draft-header-controls";
import { ReaderBanner } from "@/features/drafts/reader-banner";
import { StaleDraftBand } from "@/features/drafts/stale-draft-band";
import { useDraftAccess } from "@/features/drafts/use-draft-access";
import { track } from "@/features/product-tips/track";
import { RunControls } from "@/features/runs/run-controls";
import conductorIcon from "@/features/shell/conductor-icon.svg";
import {
	NetworkCrumb,
	ProjectCrumb,
	VersionBadge,
} from "@/features/shell/crumbs";
import { useReadOnlyVersion } from "@/features/shell/use-read-only-version";
import { Minimize2Icon } from "@/ui/icons";

export function FullViewBar({
	project,
	name,
	tab,
	container,
	onExit,
}: {
	project: string;
	name: string;
	tab: string;
	container: RefObject<HTMLElement | null>;
	onExit: () => void;
}) {
	const { t } = useLingui();
	const readOnly = useReadOnlyVersion();
	const access = useDraftAccess();
	return (
		<>
			<div className="flex min-h-12 shrink-0 flex-wrap items-center gap-2 px-3 max-md:py-2">
				<div className="flex min-w-0 flex-1 items-center gap-2">
					<Link
						to="/"
						aria-label={t`Conductor`}
						onClick={() => track("breadcrumb_used", { part: "home" })}
						className="flex size-8 shrink-0 items-center justify-center rounded-sm hover:bg-accent"
					>
						<img src={conductorIcon} alt="" className="size-5.5" />
					</Link>
					<ProjectCrumb
						project={project}
						inNetwork
						quiet
						container={container}
					/>
					<NetworkCrumb
						project={project}
						name={name}
						quiet
						container={container}
					/>
					<VersionBadge
						project={project}
						name={name}
						quiet
						container={container}
					/>
					<span
						aria-hidden
						className="shrink-0 text-xl font-extralight text-border-strong"
					>
						/
					</span>
					<span className="shrink-0 px-2.5 text-sm font-medium">{tab}</span>
				</div>
				{!readOnly && (
					// Below md the controls take a line of their own, which keeps Exit in view.
					<div className="flex shrink-0 flex-wrap items-center gap-2 max-md:order-last max-md:basis-full">
						{access === "writer" ? (
							<DraftHeaderControls
								project={project}
								name={name}
								shortcut={false}
							/>
						) : (
							access === "reader" && (
								<ReaderBanner project={project} name={name} />
							)
						)}
						<RunControls project={project} name={name} quiet />
					</div>
				)}
				<TooltipButton
					variant="ghost"
					size="lg"
					label={t`Exit full view (Esc)`}
					aria-label={undefined}
					side="bottom"
					container={container}
					onClick={onExit}
				>
					<Minimize2Icon />
					<span className="max-md:sr-only">{t`Exit full view`}</span>
				</TooltipButton>
			</div>
			{!readOnly && <StaleDraftBand project={project} name={name} />}
		</>
	);
}
