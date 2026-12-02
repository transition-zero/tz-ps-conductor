import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { Project } from "@tz-ps-conductor/sdk/generated/model/project";
import { useRef } from "react";
import { Button } from "@/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/ui/dialog";

const SHOWN = 6;

export function DeleteProjectsDialog({
	open,
	projects,
	onOpenChange,
	onDelete,
	finalFocus,
}: {
	open: boolean;
	projects: Project[];
	onOpenChange: (open: boolean) => void;
	onDelete: (projects: Project[]) => void;
	finalFocus: () => boolean;
}) {
	const { t, i18n } = useLingui();
	const cancel = useRef<HTMLButtonElement>(null);
	const count = projects.length;
	const networks = projects.reduce((sum, p) => sum + p.network_count, 0);
	const more = i18n.number(count - SHOWN);
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent initialFocus={cancel} finalFocus={finalFocus}>
				<DialogHeader>
					<DialogTitle>
						{t`Delete ${plural(count, { one: "# project", other: "# projects" })}`}
					</DialogTitle>
				</DialogHeader>
				<ul className="rounded-md bg-background py-1 text-sm">
					{projects.slice(0, SHOWN).map((project) => (
						<li
							key={project.name}
							className="flex items-center justify-between gap-4 px-4 py-2"
						>
							<span className="min-w-0 wrap-anywhere">{project.name}</span>
							<span className="shrink-0 text-foreground-secondary tabular-nums">
								{plural(project.network_count, {
									one: "# network",
									other: "# networks",
								})}
							</span>
						</li>
					))}
					{count > SHOWN && (
						<li className="px-4 py-2 text-muted-foreground">{t`and ${more} more`}</li>
					)}
				</ul>
				<DialogDescription className="text-sm/relaxed text-foreground-secondary">
					{networks > 0 && count === 1
						? t`Its ${plural(networks, { one: "# network is", other: "# networks are" })} deleted with it, with every version. This cannot be undone.`
						: networks > 0
							? t`Their ${plural(networks, { one: "# network is", other: "# networks are" })} deleted with them, with every version. This cannot be undone.`
							: t`This cannot be undone.`}
				</DialogDescription>
				<DialogFooter>
					<Button
						variant="destructive"
						size="lg"
						className="me-auto"
						onClick={() => onDelete(projects)}
					>
						{t`Delete`}
					</Button>
					<Button ref={cancel} size="lg" onClick={() => onOpenChange(false)}>
						{t`Cancel`}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
