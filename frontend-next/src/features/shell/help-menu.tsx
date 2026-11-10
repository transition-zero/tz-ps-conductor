import { useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import {
	BookOpenIcon,
	BugIcon,
	LifeBuoyIcon,
	LightbulbIcon,
	MessageSquareIcon,
} from "@/ui/icons";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";
import { BugReportForm, FeedbackForm, IdeaForm } from "./feedback-form";

const FORMS = { bug: BugReportForm, idea: IdeaForm, feedback: FeedbackForm };

type Kind = keyof typeof FORMS;

const ITEM =
	"flex h-9 w-full items-center gap-2.5 rounded-md px-2.5 text-start text-sm transition-colors hover:bg-accent [&>svg]:size-4 [&>svg]:text-foreground-secondary";

export function HelpMenu() {
	const { t } = useLingui();
	const [open, setOpen] = useState(false);
	const [kind, setKind] = useState<Kind | null>(null);
	const Form = kind && FORMS[kind];
	const kinds = [
		["bug", BugIcon, t`Report a bug`],
		["idea", LightbulbIcon, t`Suggest an idea`],
		["feedback", MessageSquareIcon, t`Send feedback`],
	] as const;

	return (
		<Popover
			open={open}
			onOpenChange={setOpen}
			onOpenChangeComplete={(next) => next || setKind(null)}
		>
			<PopoverTrigger
				render={
					<Button
						variant="ghost"
						size="icon"
						aria-label={t`Help and feedback`}
						title={t`Help and feedback`}
						className="group/help"
					/>
				}
			>
				<LifeBuoyIcon
					className="size-4 motion-safe:transition-transform motion-safe:duration-flourish motion-safe:ease-spring motion-safe:group-hover/help:rotate-45"
					strokeWidth={1.75}
				/>
			</PopoverTrigger>
			<PopoverContent
				align="end"
				sideOffset={6}
				// Each view keeps its final width while the popup grows around it, so nothing rewraps.
				className={cn(
					"box-content overflow-hidden p-0",
					Form ? "w-96" : "w-60",
				)}
			>
				{Form ? (
					<Form onBack={() => setKind(null)} onDone={() => setOpen(false)} />
				) : (
					<div className="flex w-60 flex-col p-1">
						<Tooltip>
							<TooltipTrigger
								render={<button type="button" aria-disabled />}
								className={cn(
									ITEM,
									"cursor-default opacity-50 hover:bg-transparent",
								)}
							>
								<BookOpenIcon />
								{t`Documentation`}
							</TooltipTrigger>
							<TooltipContent>{t`Coming soon`}</TooltipContent>
						</Tooltip>
						<div className="-mx-1 my-1 h-px bg-border" />
						{kinds.map(([value, Icon, label]) => (
							<button
								key={value}
								type="button"
								className={ITEM}
								onClick={() => setKind(value)}
							>
								<Icon />
								{label}
							</button>
						))}
					</div>
				)}
			</PopoverContent>
		</Popover>
	);
}
