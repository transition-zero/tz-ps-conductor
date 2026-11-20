import { useQueryClient } from "@tanstack/react-query";
import type { ExtendedFloat } from "@tz-ps-conductor/sdk/generated/model/extendedFloat";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import type { NetworkSeriesItem } from "@tz-ps-conductor/sdk/generated/model/networkSeriesItem";
import type { NetworkSeriesWrite } from "@tz-ps-conductor/sdk/generated/model/networkSeriesWrite";
import type { SeriesPatch } from "@tz-ps-conductor/sdk/generated/model/seriesPatch";
import {
	useUpdateNetworkSeries,
	useWriteNetworkSeriesItem,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	type ComponentProps,
	type ReactNode,
	useEffect,
	useRef,
	useState,
} from "react";
import { withFieldGroup } from "#/features/forms/app-form";
import { DescriptionTextarea } from "#/features/forms/description-textarea";
import { FieldControl, FieldMessage } from "#/features/forms/field-message";
import type { ProblemMapping } from "#/features/forms/problem";
import { problemSlug, readProblem } from "#/features/forms/problem";
import { useRefusal } from "#/features/forms/refusal";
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
	contentProps,
	children,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	className?: string;
	contentProps?: Omit<
		ComponentProps<typeof DialogContent>,
		"className" | "children"
	>;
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
			<DialogContent className={className} {...contentProps}>
				{open &&
					children({
						onSubmittingChange: setSubmitting,
						onDone: () => onOpenChange(false),
					})}
			</DialogContent>
		</Dialog>
	);
}

export function sameValues(
	held: readonly ExtendedFloat[],
	values: readonly ExtendedFloat[],
): boolean {
	return (
		held.length === values.length &&
		held.every((value, index) => value === values[index])
	);
}

export type SaveOutcome = "unchanged" | "saved" | "refused";

// `written` is what the server answered, when the patch was sent.
export interface PatchSaved {
	outcome: SaveOutcome;
	written?: NetworkSeriesWrite;
}

function isStale(error: unknown): boolean {
	const problem = readProblem(error);
	const slug = problem === undefined ? undefined : problemSlug(problem);
	return slug === "precondition-failed" || slug === "version-conflict";
}

// A PATCH refusal locates each value at `Type.component.attribute`.
function columnMessages(error: unknown): string[] {
	return (readProblem(error)?.errors ?? []).flatMap(({ location, message }) => {
		const parts = location.split(".");
		if (parts.length < 3 || /^(body|query)$/.test(parts[0] ?? "")) {
			return [];
		}
		const component = parts.slice(1, -1).join(".");
		return [`${component} ${parts.at(-1)}: ${message}`];
	});
}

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
	const version = held?.version_id ?? network.version_id;
	const write = useWriteNetworkSeriesItem({
		request: { headers: ifMatch(version) },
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
		let written: NetworkSeriesWrite;
		try {
			written = await write.mutateAsync({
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
			if (isStale(error)) {
				setStale(true);
			} else {
				refuse(error, ["title", "description"]);
			}
			return "refused";
		}
		if (written.created || written.version_id !== version) {
			await settle(queryClient, network);
		}
		return written.created ? "saved" : "unchanged";
	};

	const reload = async () => {
		await settle(queryClient, network);
		setStale(false);
	};

	return { save, reload, stale, refusal, clear };
}

// Many whole series as one version, with If-Match at `version`. An empty patch is
// not sent. `fail` sorts an error from the caller's own preparation the same way.
export function useSeriesPatch(
	network: Network,
	version: string | null | undefined,
) {
	const queryClient = useQueryClient();
	const [stale, setStale] = useState(false);
	const [problems, setProblems] = useState<string[]>([]);
	const { refusal, reset, refuse, clear } = useRefusal<TextField>();
	const update = useUpdateNetworkSeries({
		request: { headers: ifMatch(version) },
	});

	const begin = () => {
		reset();
		setStale(false);
		setProblems([]);
	};

	const fail = (error: unknown) => {
		if (isStale(error)) {
			setStale(true);
		} else {
			setProblems(columnMessages(error));
			refuse(error, ["title", "description"]);
		}
	};

	const save = async (
		patch: SeriesPatch,
		{ title, description }: VersionText,
	): Promise<PatchSaved> => {
		if (Object.keys(patch).length === 0) {
			return { outcome: "unchanged" };
		}
		let written: NetworkSeriesWrite;
		try {
			written = await update.mutateAsync({
				project: network.project,
				name: network.name,
				data: patch,
				params: {
					title: title.trim() || undefined,
					description: description.trim() || undefined,
				},
			});
		} catch (error) {
			fail(error);
			return { outcome: "refused" };
		}
		// A write that changes nothing skips the If-Match check, so it can answer a newer
		// version than the one sent.
		if (written.version_id !== version) {
			await settle(queryClient, network);
		}
		return { outcome: written.created ? "saved" : "unchanged", written };
	};

	const reload = async () => {
		await settle(queryClient, network);
		setStale(false);
	};

	return {
		begin,
		save,
		fail,
		reload,
		stale,
		setStale,
		problems,
		setProblems,
		refusal,
		clear,
	};
}

// `problems`, one line each, stand in for the refusal's own message.
export function SaveProblems({
	name,
	stale,
	onReload,
	refusal,
	problems = [],
}: {
	name: string;
	stale: boolean;
	onReload: () => void;
	refusal: string | undefined;
	problems?: readonly string[];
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
			{(problems.length > 0 || refusal !== undefined) && (
				<Alert variant="destructive">
					<AlertTitle>Could not save the series.</AlertTitle>
					<AlertDescription>
						{problems.length > 0 ? (
							<ul>
								{problems.map((problem) => (
									<li key={problem}>{problem}</li>
								))}
							</ul>
						) : (
							refusal
						)}
					</AlertDescription>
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
							<FieldControl error={refusal.fields.title}>
								<Input
									id={`${idPrefix}-title`}
									value={field.state.value}
									onBlur={field.handleBlur}
									onChange={(event) => {
										onEdit("title");
										field.handleChange(event.target.value);
									}}
								/>
							</FieldControl>
							<FieldMessage description="Left blank, the server titles the version." />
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
							<FieldControl error={refusal.fields.description} place="top-end">
								<DescriptionTextarea
									id={`${idPrefix}-description`}
									value={field.state.value}
									placeholder="What changed and why"
									onBlur={field.handleBlur}
									onChange={(event) => {
										onEdit("description");
										field.handleChange(event.target.value);
									}}
								/>
							</FieldControl>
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
	label = "Save as a new version",
}: {
	submitting: boolean;
	ready: boolean;
	onCancel: () => void;
	label?: string;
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
				{submitting ? "Saving…" : label}
			</Button>
		</DialogFooter>
	);
}
