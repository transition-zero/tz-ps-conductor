import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useMatches, useParams } from "@tanstack/react-router";
import { getGetVersionQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import { getGetNetworkQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { type ReactNode, useState } from "react";
import type { UsageEvents } from "@/features/product-tips/events";
import { track } from "@/features/product-tips/track";
import {
	discussionLink,
	ideaLink,
	issueLink,
	type PageDetails,
	type Rating,
} from "@/features/shell/feedback-link";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { ChevronLeftIcon, ThumbsDownIcon, ThumbsUpIcon } from "@/ui/icons";
import { toast } from "@/ui/toast";

interface FormProps {
	onBack: () => void;
	onDone: () => void;
}

function usePageDetails(): PageDetails {
	const { i18n } = useLingui();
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
		desktop: "desktop" in window,
		route,
		framework: network.data?.framework,
		window: `${window.innerWidth}×${window.innerHeight}`,
		theme: document.documentElement.classList.contains("dark")
			? "dark"
			: "light",
		language: i18n.locale,
		userAgent: navigator.userAgent,
	};
}

function FormFrame({
	title,
	placeholder,
	opened,
	link,
	event,
	actions,
	onBack,
	onDone,
}: FormProps & {
	title: string;
	placeholder: string;
	opened: string;
	link: (text: string, details: PageDetails | undefined) => string;
	event: UsageEvents["feedback_opened"];
	actions?: ReactNode;
}) {
	const { t } = useLingui();
	const details = usePageDetails();
	const [text, setText] = useState("");
	const [withPage, setWithPage] = useState(true);

	function send() {
		window.open(
			link(text, withPage ? details : undefined),
			"_blank",
			"noopener",
		);
		track("feedback_opened", event);
		toast.add({ title: opened });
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
				<h2 className="flex-1 font-medium">{title}</h2>
				{actions}
			</div>
			<div className="flex flex-col gap-2.5 px-3 pb-3">
				<textarea
					// biome-ignore lint/a11y/noAutofocus: the form opens from a click on its kind, for typing at once.
					autoFocus
					aria-label={title}
					value={text}
					placeholder={placeholder}
					onChange={(event) => setText(event.target.value)}
					className="min-h-32 rounded-sm border border-input bg-background px-2.5 py-2 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
				/>
				<label className="flex w-fit cursor-pointer items-center gap-2 text-sm text-foreground-secondary">
					<input
						type="checkbox"
						checked={withPage}
						onChange={(event) => setWithPage(event.target.checked)}
						className="size-4 accent-brand"
					/>
					{t`Mention the page you're on`}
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

export function BugReportForm(props: FormProps) {
	const { t } = useLingui();
	return (
		<FormFrame
			{...props}
			title={t`Report a bug`}
			placeholder={t`What happened, and what did you expect?`}
			opened={t`Bug report opened on GitHub`}
			link={issueLink}
			event={{ kind: "bug" }}
		/>
	);
}

export function IdeaForm(props: FormProps) {
	const { t } = useLingui();
	return (
		<FormFrame
			{...props}
			title={t`Suggest an idea`}
			placeholder={t`What would you like to be able to do?`}
			opened={t`Idea opened on GitHub`}
			link={ideaLink}
			event={{ kind: "idea" }}
		/>
	);
}

const RATINGS = { up: "like", down: "dislike", none: "none" } as const;

export function FeedbackForm(props: FormProps) {
	const { t } = useLingui();
	const [rating, setRating] = useState<Rating | null>(null);
	const ratings = [
		["up", ThumbsUpIcon, t`Like`],
		["down", ThumbsDownIcon, t`Dislike`],
	] as const;
	return (
		<FormFrame
			{...props}
			title={t`Send feedback`}
			placeholder={t`What's working, or what isn't?`}
			opened={t`Feedback opened on GitHub`}
			link={(comment, details) => discussionLink({ rating, comment }, details)}
			event={{ kind: "feedback", rating: RATINGS[rating ?? "none"] }}
			actions={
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
								rating === value && "bg-brand-soft text-brand hover:text-brand",
							)}
						>
							<Icon strokeWidth={1.75} />
						</Button>
					))}
				</div>
			}
		/>
	);
}
