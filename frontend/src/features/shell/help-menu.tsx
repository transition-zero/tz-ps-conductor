import { useLingui } from "@lingui/react/macro";
import { useState } from "react";
import {
	BugReportForm,
	FeedbackForm,
	IdeaForm,
} from "@/features/shell/feedback-form";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import {
	BugIcon,
	LightbulbIcon,
	MessageSquareIcon,
	MessagesSquareIcon,
} from "@/ui/icons";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";

const FORMS = { bug: BugReportForm, idea: IdeaForm, feedback: FeedbackForm };

type Kind = keyof typeof FORMS;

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
						aria-label={t`Feedback`}
						title={t`Feedback`}
					/>
				}
			>
				<MessagesSquareIcon className="size-4" strokeWidth={1.75} />
			</PopoverTrigger>
			<PopoverContent
				align="end"
				sideOffset={6}
				className={cn(
					"box-content overflow-hidden p-0",
					Form ? "w-96" : "w-60",
				)}
			>
				{Form ? (
					<Form onBack={() => setKind(null)} onDone={() => setOpen(false)} />
				) : (
					<div className="flex w-60 flex-col p-1">
						{kinds.map(([value, Icon, label]) => (
							<button
								key={value}
								type="button"
								className="flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-start text-sm transition-colors hover:bg-accent [&>svg]:size-4 [&>svg]:text-foreground-secondary"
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
