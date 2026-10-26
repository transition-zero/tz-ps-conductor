import {
	ChatCircleDotsIcon,
	ThumbsDownIcon,
	ThumbsUpIcon,
} from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useParams, useRouterState } from "@tanstack/react-router";
import { useState } from "react";
import { useAppForm } from "#/features/forms/app-form";
import { isInDesktopApp } from "#/features/updates/desktop-bridge";
import { getGetVersionQueryOptions } from "#/sdk/generated/capabilities/capabilities";
import { getGetNetworkQueryOptions } from "#/sdk/generated/networks/networks";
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
import { ToggleGroup, ToggleGroupItem } from "#/ui/components/toggle-group";
import {
	discussionLink,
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

interface BugDraft {
	title: string;
	description: string;
	details: boolean;
}

interface RateDraft {
	rating: Rating | undefined;
	comment: string;
	details: boolean;
}

const EMPTY_BUG: BugDraft = { title: "", description: "", details: true };
const EMPTY_RATE: RateDraft = {
	rating: undefined,
	comment: "",
	details: true,
};

function ClearButton({ onClick }: { onClick: () => void }) {
	return (
		<Button type="button" variant="ghost" onClick={onClick}>
			Clear
		</Button>
	);
}

function BugForm({
	draft,
	onDraft,
	onDone,
}: {
	draft: BugDraft;
	onDraft: (draft: BugDraft) => void;
	onDone: () => void;
}) {
	const details = usePageDetails();
	const form = useAppForm({
		defaultValues: draft,
		listeners: { onChange: ({ formApi }) => onDraft(formApi.state.values) },
		onSubmit: ({ value }) => {
			open(issueLink(value, value.details ? details : undefined));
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
							<FieldLabel htmlFor="feedback-title">Title</FieldLabel>
							<Input
								id="feedback-title"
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
							<FieldLabel htmlFor="feedback-description">
								Description
							</FieldLabel>
							<Textarea
								id="feedback-description"
								value={field.state.value}
								onChange={(event) => field.handleChange(event.target.value)}
							/>
						</Field>
					)}
				</form.Field>
				<form.Field name="details">
					{(field) => (
						<IncludeDetails
							id="feedback-bug-details"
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
						form.reset(EMPTY_BUG);
						onDraft(EMPTY_BUG);
					}}
				/>
			</div>
		</form>
	);
}

function RateForm({
	draft,
	onDraft,
	onDone,
}: {
	draft: RateDraft;
	onDraft: (draft: RateDraft) => void;
	onDone: () => void;
}) {
	const details = usePageDetails();
	const form = useAppForm({
		defaultValues: draft,
		listeners: { onChange: ({ formApi }) => onDraft(formApi.state.values) },
		onSubmit: ({ value }) => {
			if (value.rating !== undefined) {
				open(
					discussionLink(
						{ rating: value.rating, comment: value.comment },
						value.details ? details : undefined,
					),
				);
				onDone();
			}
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
				<form.Field name="rating">
					{(field) => (
						<ToggleGroup
							variant="outline"
							value={field.state.value === undefined ? [] : [field.state.value]}
							onValueChange={(values) =>
								field.handleChange(values[0] as Rating | undefined)
							}
						>
							<ToggleGroupItem value="up" aria-label="Thumbs up">
								<ThumbsUpIcon />
							</ToggleGroupItem>
							<ToggleGroupItem value="down" aria-label="Thumbs down">
								<ThumbsDownIcon />
							</ToggleGroupItem>
						</ToggleGroup>
					)}
				</form.Field>
				<form.Field name="comment">
					{(field) => (
						<Field>
							<FieldLabel htmlFor="feedback-comment">Comment</FieldLabel>
							<Textarea
								id="feedback-comment"
								value={field.state.value}
								onChange={(event) => field.handleChange(event.target.value)}
							/>
						</Field>
					)}
				</form.Field>
				<form.Field name="details">
					{(field) => (
						<IncludeDetails
							id="feedback-rate-details"
							checked={field.state.value}
							onChange={field.handleChange}
						/>
					)}
				</form.Field>
			</FieldGroup>
			<div className="flex gap-2">
				<form.Subscribe selector={(state) => state.values.rating !== undefined}>
					{(rated) => (
						<Button type="submit" className="flex-1" disabled={!rated}>
							Open on GitHub
						</Button>
					)}
				</form.Subscribe>
				<ClearButton
					onClick={() => {
						form.reset(EMPTY_RATE);
						onDraft(EMPTY_RATE);
					}}
				/>
			</div>
		</form>
	);
}

export function FeedbackButton() {
	const [isOpen, setOpen] = useState(false);
	const [bug, setBug] = useState(EMPTY_BUG);
	const [rate, setRate] = useState(EMPTY_RATE);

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
				<Tabs defaultValue="bug">
					<TabsList>
						<TabsTrigger value="bug">Report a bug</TabsTrigger>
						<TabsTrigger value="rate">Rate</TabsTrigger>
					</TabsList>
					<TabsContent value="bug">
						<BugForm
							draft={bug}
							onDraft={setBug}
							onDone={() => setOpen(false)}
						/>
					</TabsContent>
					<TabsContent value="rate">
						<RateForm
							draft={rate}
							onDraft={setRate}
							onDone={() => setOpen(false)}
						/>
					</TabsContent>
				</Tabs>
			</PopoverContent>
		</Popover>
	);
}
