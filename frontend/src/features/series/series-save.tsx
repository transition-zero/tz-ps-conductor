import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { withFieldGroup } from "#/features/forms/app-form";
import { FieldMessage } from "#/features/forms/field-message";
import type { ProblemMapping } from "#/features/forms/problem";
import { problemSlug, readProblem } from "#/features/forms/problem";
import { useRefusal } from "#/features/forms/refusal";
import type { ExtendedFloat } from "#/sdk/generated/model/extendedFloat";
import type { Network } from "#/sdk/generated/model/network";
import type { NetworkSeriesItem } from "#/sdk/generated/model/networkSeriesItem";
import { useWriteNetworkSeriesItem } from "#/sdk/generated/networks/networks";
import {
	Alert,
	AlertAction,
	AlertDescription,
	AlertTitle,
} from "#/ui/components/alert";
import { Button } from "#/ui/components/button";
import { Dialog, DialogContent, DialogFooter } from "#/ui/components/dialog";
import { Field, FieldLabel } from "#/ui/components/field";
import { Input } from "#/ui/components/input";
import { Textarea } from "#/ui/components/textarea";
import type { SeriesAddress } from "./series-read";
import { ifMatch, settle } from "./series-write";

export interface VersionText {
	title: string;
	description: string;
}

type TextField = keyof VersionText;

interface SeriesDialogBody {
	onSubmittingChange: (submitting: boolean) => void;
	onDone: () => void;
}

export function SeriesWriteDialog({
	open,
	onOpenChange,
	className,
	children,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	className?: string;
	children: (body: SeriesDialogBody) => ReactNode;
}) {
	const [submitting, setSubmitting] = useState(false);
	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				if (next || !submitting) {
					onOpenChange(next);
				}
			}}
		>
			<DialogContent className={className}>
				{open &&
					children({
						onSubmittingChange: setSubmitting,
						onDone: () => onOpenChange(false),
					})}
			</DialogContent>
		</Dialog>
	);
}

function sameValues(
	held: readonly ExtendedFloat[],
	values: readonly ExtendedFloat[],
): boolean {
	return (
		held.length === values.length &&
		held.every((value, index) => value === values[index])
	);
}

export type SaveOutcome = "unchanged" | "saved" | "refused";

// The If-Match is the version the held series was read at, else the network's, since
// an empty field has no series read.
export function useSeriesSave({
	network,
	address: { project, network: name, type, attribute, component },
	held,
}: {
	network: Network;
	address: SeriesAddress;
	held: NetworkSeriesItem | undefined;
}) {
	const queryClient = useQueryClient();
	const [stale, setStale] = useState(false);
	const { refusal, reset, refuse, clear } = useRefusal<TextField>();
	const write = useWriteNetworkSeriesItem({
		request: { headers: ifMatch(held?.version_id ?? network.version_id) },
	});

	const save = async (
		values: ExtendedFloat[],
		{ title, description }: VersionText,
	): Promise<SaveOutcome> => {
		reset();
		setStale(false);
		if (held !== undefined && sameValues(held.values, values)) {
			return "unchanged";
		}
		try {
			await write.mutateAsync({
				project,
				name,
				type,
				attribute,
				componentName: component,
				data: { values },
				params: {
					title: title.trim() || undefined,
					description: description.trim() || undefined,
				},
			});
		} catch (error) {
			const problem = readProblem(error);
			const slug = problem === undefined ? undefined : problemSlug(problem);
			if (slug === "precondition-failed" || slug === "version-conflict") {
				setStale(true);
			} else {
				refuse(error, ["title", "description"]);
			}
			return "refused";
		}
		await settle(queryClient, network);
		return "saved";
	};

	const reload = async () => {
		await settle(queryClient, network);
		setStale(false);
	};

	return { save, reload, stale, refusal, clear };
}

export function SaveProblems({
	name,
	stale,
	onReload,
	refusal,
}: {
	name: string;
	stale: boolean;
	onReload: () => void;
	refusal: string | undefined;
}) {
	return (
		<>
			{stale && (
				<Alert variant="destructive">
					<AlertTitle>{name} changed since you opened it.</AlertTitle>
					<AlertDescription>Reload it, then save again.</AlertDescription>
					<AlertAction>
						<Button
							type="button"
							size="sm"
							variant="outline"
							onClick={onReload}
						>
							Reload
						</Button>
					</AlertAction>
				</Alert>
			)}
			{refusal !== undefined && (
				<Alert variant="destructive">
					<AlertTitle>Could not save the series.</AlertTitle>
					<AlertDescription>{refusal}</AlertDescription>
				</Alert>
			)}
		</>
	);
}

// A title or description still as the dialog wrote it follows `auto`; one the person
// typed is kept. A blank description is refilled, a blank title is not.
export const VersionTextFields = withFieldGroup({
	defaultValues: { title: "", description: "" } as VersionText,
	props: {
		idPrefix: "series",
		auto: { title: "", description: "" } as VersionText,
		refusal: { fields: {} } as ProblemMapping<TextField>,
		onEdit: (_field: TextField) => {},
	},
	render: function VersionTextFieldsRender({
		group,
		idPrefix,
		auto,
		refusal,
		onEdit,
	}) {
		const { title: autoTitle, description: autoDescription } = auto;
		// The form's own defaults count as the dialog's text.
		const last = useRef<VersionText | undefined>(undefined);
		useEffect(() => {
			last.current ??= {
				title: group.getFieldValue("title"),
				description: group.getFieldValue("description"),
			};
			if (group.getFieldValue("title") === last.current.title) {
				group.setFieldValue("title", autoTitle);
			}
			const description = group.getFieldValue("description");
			if (
				description.trim() === "" ||
				description === last.current.description
			) {
				group.setFieldValue("description", autoDescription);
			}
			last.current = { title: autoTitle, description: autoDescription };
		}, [group, autoTitle, autoDescription]);

		return (
			<>
				<group.Field name="title">
					{(field) => (
						<Field data-invalid={refusal.fields.title !== undefined}>
							<FieldLabel htmlFor={`${idPrefix}-title`}>
								Version title
							</FieldLabel>
							<Input
								id={`${idPrefix}-title`}
								value={field.state.value}
								aria-invalid={refusal.fields.title !== undefined}
								onBlur={field.handleBlur}
								onChange={(event) => {
									onEdit("title");
									field.handleChange(event.target.value);
								}}
							/>
							<FieldMessage
								error={refusal.fields.title}
								description="Left blank, the server titles the version."
							/>
						</Field>
					)}
				</group.Field>
				<group.Field name="description">
					{(field) => (
						<Field data-invalid={refusal.fields.description !== undefined}>
							<FieldLabel htmlFor={`${idPrefix}-description`}>
								Description
								<span className="font-normal text-muted-foreground">
									(optional)
								</span>
							</FieldLabel>
							<Textarea
								id={`${idPrefix}-description`}
								value={field.state.value}
								placeholder="What changed and why"
								onBlur={field.handleBlur}
								onChange={(event) => {
									onEdit("description");
									field.handleChange(event.target.value);
								}}
							/>
							<FieldMessage error={refusal.fields.description} />
						</Field>
					)}
				</group.Field>
			</>
		);
	},
});

export function SaveFooter({
	submitting,
	ready,
	onCancel,
}: {
	submitting: boolean;
	ready: boolean;
	onCancel: () => void;
}) {
	return (
		<DialogFooter>
			<Button
				type="button"
				variant="outline"
				disabled={submitting}
				onClick={onCancel}
			>
				Cancel
			</Button>
			<Button type="submit" disabled={submitting || !ready}>
				{submitting ? "Saving…" : "Save as a new version"}
			</Button>
		</DialogFooter>
	);
}
