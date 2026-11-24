import {
	BugIcon,
	ChatCircleDotsIcon,
	LightbulbIcon,
	ThumbsDownIcon,
	ThumbsUpIcon,
} from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useParams, useRouterState } from "@tanstack/react-router";
import { getGetVersionQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import { getGetNetworkQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { type ReactNode, useState } from "react";
import { useAppForm } from "#/features/forms/app-form";
import { isInDesktopApp } from "#/features/updates/desktop-bridge";
import { Button } from "#/ui/components/button";
import { Checkbox } from "#/ui/components/checkbox";
import { Field, FieldGroup, FieldLabel } from "#/ui/components/field";
import { Input } from "#/ui/components/input";
import { Label } from "#/ui/components/label";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "#/ui/components/popover";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "#/ui/components/tabs";
import { Textarea } from "#/ui/components/textarea";
import {
	discussionLink,
	ideaLink,
	issueLink,
	type PageDetails,
	type Rating,
} from "./feedback-link";

// The route pattern, not the path: the path names the user's project and network.
function usePageDetails(): PageDetails {
	const version = useQuery(getGetVersionQueryOptions()).data?.version;
	const route = useRouterState({
		select: (state) =>
			state.matches.at(-1)?.fullPath ?? state.location.pathname,
	});
	const { project, name } = useParams({ strict: false });
	const network = useQuery({
		...getGetNetworkQueryOptions(project ?? "", name ?? ""),
		enabled: project !== undefined && name !== undefined,
	});

	return {
		version,
		desktop: isInDesktopApp(),
		route,
		framework: network.data?.framework,
		userAgent: navigator.userAgent,
	};
}

function open(url: string) {
	window.open(url, "_blank", "noopener");
}

function IncludeDetails({
	id,
	checked,
	onChange,
}: {
	id: string;
	checked: boolean;
	onChange: (checked: boolean) => void;
}) {
	return (
		<div className="flex items-center gap-2">
			<Checkbox
				id={id}
				checked={checked}
				onCheckedChange={(next) => onChange(next === true)}
			/>
			<Label htmlFor={id} className="font-normal">
				Include page details
			</Label>
		</div>
	);
}

type Choice = "bug" | "idea" | "up" | "down";

interface TextDraft {
	title: string;
	description: string;
	details: boolean;
}

interface RateDraft {
	comment: string;
	details: boolean;
}

interface Drafts {
	bug: TextDraft;
	idea: TextDraft;
	up: RateDraft;
	down: RateDraft;
}

const EMPTY_DRAFTS: Drafts = {
	bug: { title: "", description: "", details: true },
	idea: { title: "", description: "", details: false },
	up: { comment: "", details: true },
	down: { comment: "", details: true },
};

const CHOICES: {
	value: Choice;
	label: string;
	name: string;
	icon: ReactNode;
}[] = [
	{ value: "bug", label: "Bug", name: "Report a bug", icon: <BugIcon /> },
	{
		value: "idea",
		label: "Idea",
		name: "Request a feature",
		icon: <LightbulbIcon />,
	},
	{ value: "up", label: "Like", name: "Thumbs up", icon: <ThumbsUpIcon /> },
	{
		value: "down",
		label: "Dislike",
		name: "Thumbs down",
		icon: <ThumbsDownIcon />,
	},
];

function ClearButton({ onClick }: { onClick: () => void }) {
	return (
		<Button type="button" variant="ghost" onClick={onClick}>
			Clear
		</Button>
	);
}

function TextForm({
	kind,
	draft,
	onDraft,
	onDone,
}: {
	kind: "bug" | "idea";
	draft: TextDraft;
	onDraft: (draft: TextDraft) => void;
	onDone: () => void;
}) {
	const details = usePageDetails();
	const empty = EMPTY_DRAFTS[kind];
	const form = useAppForm({
		defaultValues: draft,
		listeners: { onChange: ({ formApi }) => onDraft(formApi.state.values) },
		onSubmit: ({ value }) => {
			const shown = value.details ? details : undefined;
			open(kind === "bug" ? issueLink(value, shown) : ideaLink(value, shown));
			onDone();
		},
	});

	return (
		<form
			noValidate
			onSubmit={(event) => {
				event.preventDefault();
				void form.handleSubmit();
			}}
			className="grid gap-3"
		>
			<FieldGroup>
				<form.Field name="title">
					{(field) => (
						<Field>
							<FieldLabel htmlFor={`feedback-${kind}-title`}>Title</FieldLabel>
							<Input
								id={`feedback-${kind}-title`}
								value={field.state.value}
								maxLength={120}
								onChange={(event) => field.handleChange(event.target.value)}
							/>
						</Field>
					)}
				</form.Field>
				<form.Field name="description">
					{(field) => (
						<Field>
							<FieldLabel htmlFor={`feedback-${kind}-description`}>
								{kind === "bug" ? "Description" : "What would you like to do?"}
							</FieldLabel>
							<Textarea
								id={`feedback-${kind}-description`}
								value={field.state.value}
								onChange={(event) => field.handleChange(event.target.value)}
							/>
						</Field>
					)}
				</form.Field>
				<form.Field name="details">
					{(field) => (
						<IncludeDetails
							id={`feedback-${kind}-details`}
							checked={field.state.value}
							onChange={field.handleChange}
						/>
					)}
				</form.Field>
			</FieldGroup>
			<div className="flex gap-2">
				<form.Subscribe selector={(state) => state.values.title.trim() !== ""}>
					{(titled) => (
						<Button type="submit" className="flex-1" disabled={!titled}>
							Open on GitHub
						</Button>
					)}
				</form.Subscribe>
				<ClearButton
					onClick={() => {
						form.reset(empty);
						onDraft(empty);
					}}
				/>
			</div>
		</form>
	);
}

function RateForm({
	rating,
	draft,
	onDraft,
	onDone,
}: {
	rating: Rating;
	draft: RateDraft;
	onDraft: (draft: RateDraft) => void;
	onDone: () => void;
}) {
	const details = usePageDetails();
	const empty = EMPTY_DRAFTS[rating];
	const form = useAppForm({
		defaultValues: draft,
		listeners: { onChange: ({ formApi }) => onDraft(formApi.state.values) },
		onSubmit: ({ value }) => {
			open(
				discussionLink(
					{ rating, comment: value.comment },
					value.details ? details : undefined,
				),
			);
			onDone();
		},
	});

	return (
		<form
			noValidate
			onSubmit={(event) => {
				event.preventDefault();
				void form.handleSubmit();
			}}
			className="grid gap-3"
		>
			<FieldGroup>
				<form.Field name="comment">
					{(field) => (
						<Field>
							<FieldLabel htmlFor={`feedback-${rating}-comment`}>
								Comment
							</FieldLabel>
							<Textarea
								id={`feedback-${rating}-comment`}
								value={field.state.value}
								onChange={(event) => field.handleChange(event.target.value)}
							/>
						</Field>
					)}
				</form.Field>
				<form.Field name="details">
					{(field) => (
						<IncludeDetails
							id={`feedback-${rating}-details`}
							checked={field.state.value}
							onChange={field.handleChange}
						/>
					)}
				</form.Field>
			</FieldGroup>
			<div className="flex gap-2">
				<Button type="submit" className="flex-1">
					Open on GitHub
				</Button>
				<ClearButton
					onClick={() => {
						form.reset(empty);
						onDraft(empty);
					}}
				/>
			</div>
		</form>
	);
}

export function FeedbackButton() {
	const [isOpen, setOpen] = useState(false);
	const [choice, setChoice] = useState<Choice>("bug");
	const [drafts, setDrafts] = useState(EMPTY_DRAFTS);
	const done = () => setOpen(false);
	const keep =
		<K extends Choice>(key: K) =>
		(draft: Drafts[K]) =>
			setDrafts((all) => ({ ...all, [key]: draft }));

	return (
		<Popover open={isOpen} onOpenChange={setOpen}>
			<PopoverTrigger
				render={
					<Button variant="ghost" size="icon" aria-label="Feedback">
						<ChatCircleDotsIcon />
					</Button>
				}
			/>
			<PopoverContent align="end" className="w-80">
				<Tabs
					value={choice}
					onValueChange={(value) => setChoice(value as Choice)}
				>
					<TabsList activateOnFocus className="w-full">
						{CHOICES.map((entry) => (
							<TabsTrigger
								key={entry.value}
								value={entry.value}
								title={entry.name}
								className="gap-1 px-1 text-xs"
							>
								{entry.icon}
								{entry.label}
							</TabsTrigger>
						))}
					</TabsList>
					<p data-testid="feedback-choice" className="font-medium">
						{CHOICES.find((entry) => entry.value === choice)?.name}
					</p>
					<TabsContent value="bug">
						<TextForm
							kind="bug"
							draft={drafts.bug}
							onDraft={keep("bug")}
							onDone={done}
						/>
					</TabsContent>
					<TabsContent value="idea">
						<TextForm
							kind="idea"
							draft={drafts.idea}
							onDraft={keep("idea")}
							onDone={done}
						/>
					</TabsContent>
					<TabsContent value="up">
						<RateForm
							rating="up"
							draft={drafts.up}
							onDraft={keep("up")}
							onDone={done}
						/>
					</TabsContent>
					<TabsContent value="down">
						<RateForm
							rating="down"
							draft={drafts.down}
							onDraft={keep("down")}
							onDone={done}
						/>
					</TabsContent>
				</Tabs>
			</PopoverContent>
		</Popover>
	);
}
