import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useMatches, useParams } from "@tanstack/react-router";
import { getGetVersionQueryOptions } from "@tz-ps-composer/sdk/generated/capabilities/capabilities";
import { getGetNetworkQueryOptions } from "@tz-ps-composer/sdk/generated/networks/networks";
import { useState } from "react";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import {
	BookOpenIcon,
	BugIcon,
	ChevronLeftIcon,
	LifeBuoyIcon,
	LightbulbIcon,
	MessageSquareIcon,
	ThumbsDownIcon,
	ThumbsUpIcon,
} from "@/ui/icons";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";
import { toast } from "@/ui/toast";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";
import {
	discussionLink,
	ideaLink,
	issueLink,
	type PageDetails,
	type Rating,
} from "./feedback-link";
import { usePageTitle } from "./placeholder";

type Kind = "bug" | "idea" | "feedback";

const ITEM =
	"flex h-9 w-full items-center gap-2.5 rounded-md px-2.5 text-start text-sm transition-colors hover:bg-accent [&>svg]:size-4 [&>svg]:text-foreground-secondary";

// The route pattern, not the path: the path names the user's project and network.
function usePageDetails(): PageDetails {
	const version = useQuery(getGetVersionQueryOptions()).data?.version;
	const route = useMatches({
		select: (matches) => matches.at(-1)?.fullPath ?? "",
	});
	const { project, name } = useParams({ strict: false });
	const network = useQuery({
		...getGetNetworkQueryOptions(project ?? "", name ?? ""),
		enabled: project !== undefined && name !== undefined,
	});
	return {
		version,
		route,
		framework: network.data?.framework,
		userAgent: navigator.userAgent,
	};
}

function FeedbackForm({
	kind,
	onBack,
	onDone,
}: {
	kind: Kind;
	onBack: () => void;
	onDone: () => void;
}) {
	const { t } = useLingui();
	const details = usePageDetails();
	const page = usePageTitle();
	const [text, setText] = useState("");
	const [withPage, setWithPage] = useState(true);
	const [rating, setRating] = useState<Rating | null>(null);
	const copy = {
		bug: {
			title: t`Report a bug`,
			placeholder: t`What happened, and what did you expect?`,
			opened: t`Bug report opened on GitHub`,
		},
		idea: {
			title: t`Suggest an idea`,
			placeholder: t`What would you like to be able to do?`,
			opened: t`Idea opened on GitHub`,
		},
		feedback: {
			title: t`Send feedback`,
			placeholder: t`What's working, or what isn't?`,
			opened: t`Feedback opened on GitHub`,
		},
	}[kind];
	const ratings = [
		["up", ThumbsUpIcon, t`Like`],
		["down", ThumbsDownIcon, t`Dislike`],
	] as const;

	function send() {
		const shown = withPage ? details : undefined;
		const url =
			kind === "bug"
				? issueLink(text, shown)
				: kind === "idea"
					? ideaLink(text, shown)
					: discussionLink({ rating, comment: text }, shown);
		window.open(url, "_blank", "noopener");
		toast.add({ title: copy.opened });
		onDone();
	}

	return (
		<div className="flex w-96 flex-col p-1">
			<div className="flex items-center gap-1.5 px-2 pt-1.5 pb-2.5">
				<Button
					variant="ghost"
					size="icon-sm"
					aria-label={t`Back`}
					onClick={onBack}
				>
					<ChevronLeftIcon />
				</Button>
				<h2 className="flex-1 font-medium">{copy.title}</h2>
				{kind === "feedback" && (
					<div className="flex gap-1">
						{ratings.map(([value, Icon, label]) => (
							<Button
								key={value}
								variant="ghost"
								size="icon"
								aria-pressed={rating === value}
								aria-label={label}
								title={label}
								onClick={() => setRating(rating === value ? null : value)}
								className={cn(
									rating === value &&
										"bg-brand-soft text-brand hover:text-brand",
								)}
							>
								<Icon strokeWidth={1.75} />
							</Button>
						))}
					</div>
				)}
			</div>
			<div className="flex flex-col gap-2.5 px-3 pb-3">
				<textarea
					// biome-ignore lint/a11y/noAutofocus: the form opens from a click on its kind, for typing at once.
					autoFocus
					aria-label={copy.title}
					value={text}
					placeholder={copy.placeholder}
					onChange={(event) => setText(event.target.value)}
					className="min-h-32 rounded-md border border-input bg-background px-2.5 py-2 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
				/>
				<label className="flex w-fit cursor-pointer items-center gap-2 text-sm text-foreground-secondary">
					<input
						type="checkbox"
						checked={withPage}
						onChange={(event) => setWithPage(event.target.checked)}
						className="size-4 accent-brand"
					/>
					{t`Mention the page you're on`}
					{page && <span className="text-muted-foreground">· {page}</span>}
				</label>
			</div>
			<div className="flex justify-end gap-2 border-t px-3 pt-3 pb-2">
				<Button variant="ghost" onClick={onDone}>
					{t`Cancel`}
				</Button>
				<Button disabled={text.trim() === ""} onClick={send}>
					{t`Open on GitHub`}
				</Button>
			</div>
		</div>
	);
}

export function HelpMenu() {
	const { t } = useLingui();
	const [open, setOpen] = useState(false);
	const [kind, setKind] = useState<Kind | null>(null);
	const close = () => setOpen(false);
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
					kind ? "w-96" : "w-60",
				)}
			>
				{kind === null ? (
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
				) : (
					<FeedbackForm
						kind={kind}
						onBack={() => setKind(null)}
						onDone={close}
					/>
				)}
			</PopoverContent>
		</Popover>
	);
}
