import { useLingui } from "@lingui/react/macro";
import { useForm, useStore } from "@tanstack/react-form";
import { useQuery } from "@tanstack/react-query";
import type {
	Network,
	ValueQueryOverTime,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	checkNetworkDerivedValues,
	getCheckNetworkDerivedValuesUrl,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { type RefObject, useEffect, useId, useMemo, useState } from "react";
import { BOXED } from "@/features/component-panel/constants";
import {
	type ExpressionCheck,
	ExpressionEditor,
} from "@/features/expressions/expression-editor";
import { networkPreview } from "@/features/expressions/preview";
import { FloatingField } from "@/features/forms/floating-field";
import type { Formula } from "@/features/visualisation/utils";
import { problemOf } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { Badge } from "@/ui/badge";
import { Button } from "@/ui/button";
import {
	Drawer,
	DrawerClose,
	DrawerContent,
	DrawerFooter,
	DrawerHeader,
	DrawerTitle,
} from "@/ui/drawer";
import { SquareFunctionIcon, XIcon } from "@/ui/icons";
import { InputGroup, InputGroupInput } from "@/ui/input-group";
import { ScrollArea } from "@/ui/scroll-area";
import { ToggleGroup, ToggleGroupItem } from "@/ui/toggle-group";

const CHECK_PAUSE = 350;

export interface FormulaPanelProps {
	network: Pick<Network, "project" | "name" | "framework" | "version_id">;
	open: boolean;
	// Undefined opens the panel empty, for Write a formula….
	formula?: Formula;
	readOnly: boolean;
	// Why the version cannot chart a formula the check passes, such as one reading results.
	refusal?: (expression: string) => string | undefined;
	// Where focus goes on close, as the control that opened the panel may be gone.
	finalFocus?: RefObject<HTMLElement | null>;
	onOpenChange: (open: boolean) => void;
	onApply: (formula: Omit<Formula, "id">) => void;
}

export function FormulaPanel({
	open,
	onOpenChange,
	finalFocus,
	...props
}: FormulaPanelProps) {
	return (
		<Drawer open={open} onOpenChange={onOpenChange} swipeDirection="right">
			<DrawerContent finalFocus={finalFocus}>
				{open && (
					<FormulaPanelForm {...props} onClose={() => onOpenChange(false)} />
				)}
			</DrawerContent>
		</Drawer>
	);
}

function FormulaPanelForm({
	network,
	formula,
	readOnly,
	refusal,
	onApply,
	onClose,
}: Omit<FormulaPanelProps, "open" | "onOpenChange"> & { onClose: () => void }) {
	const { t } = useLingui();
	const id = useId();
	const { project, name, version_id: version = null } = network;
	const preview = useMemo(() => networkPreview(network, "derived"), [network]);
	const form = useForm({
		defaultValues: {
			name: formula?.name ?? "",
			expression: formula?.expression ?? "",
			unit: formula?.unit ?? "",
			overTime: (formula?.over_time ?? null) as ValueQueryOverTime | null,
		},
		onSubmit: ({ value }) => {
			onApply({
				name: value.name.trim(),
				expression: value.expression,
				unit: value.unit.trim() === "" ? null : value.unit.trim(),
				...(value.overTime && { over_time: value.overTime }),
			});
			onClose();
		},
	});
	const expression = useStore(form.store, (state) => state.values.expression);
	const named = useStore(
		form.store,
		(state) => state.values.name.trim() !== "",
	);

	const [checking, setChecking] = useState(expression);
	useEffect(() => {
		const pause = setTimeout(() => setChecking(expression), CHECK_PAUSE);
		return () => clearTimeout(pause);
	}, [expression]);
	const check = useQuery({
		queryKey: [
			getCheckNetworkDerivedValuesUrl(project, name),
			version,
			checking,
		],
		queryFn: ({ signal }) =>
			checkNetworkDerivedValues(
				project,
				name,
				// The check needs a name; this one is never shown or saved.
				{ derived_values: [{ name: "formula", expression: checking }] },
				{ signal },
			),
		enabled: !readOnly && checking.trim() !== "",
		staleTime: "static",
	});
	const current = !readOnly && checking === expression && check.isSuccess;
	const refused = current ? refusal?.(expression) : undefined;
	// A refusal reads as one more error, so "Checks out" shows only when there is none.
	const problems = current
		? [
				...(check.data.derived_values[0]?.problems ?? []),
				...(refused === undefined
					? []
					: [
							{
								severity: "error" as const,
								message: refused,
								position: null,
								end: null,
							},
						]),
			]
		: undefined;
	const failed = !readOnly && check.isError && checking === expression;
	const expressionCheck: ExpressionCheck | undefined = readOnly
		? undefined
		: {
				problems,
				...(failed && {
					failure: { detail: problemOf(check.error)?.detail },
				}),
			};
	const canApply =
		problems !== undefined &&
		named &&
		!problems.some(({ severity }) => severity === "error");

	const title = readOnly
		? t`Formula`
		: formula
			? t`Edit formula`
			: t`New formula`;
	return (
		<form
			noValidate
			className="flex min-h-0 flex-1 flex-col"
			onSubmit={(event) => {
				event.preventDefault();
				if (canApply) void form.handleSubmit();
			}}
		>
			<DrawerHeader className="gap-2">
				<SquareFunctionIcon className="size-4 text-brand" />
				<DrawerTitle className="me-0">{title}</DrawerTitle>
				<Badge variant="secondary" className="me-auto">
					{t`Chart value`}
				</Badge>
				<DrawerClose
					render={
						<Button variant="ghost" size="icon-sm" aria-label={t`Close`} />
					}
				>
					<XIcon />
				</DrawerClose>
			</DrawerHeader>
			<ScrollArea className="min-h-0 flex-1">
				<div className="flex flex-col gap-5 p-4">
					<form.Field name="name">
						{(field) => (
							<FloatingField
								label={t`Name`}
								end={<FormulaPanelKey attribute="name" />}
								htmlFor={`${id}-name`}
								required={!readOnly}
								invalid={false}
							>
								<InputGroup className={BOXED}>
									<InputGroupInput
										id={`${id}-name`}
										readOnly={readOnly}
										aria-required={!readOnly || undefined}
										value={field.state.value}
										onChange={(event) => field.handleChange(event.target.value)}
										className="px-3"
									/>
								</InputGroup>
							</FloatingField>
						)}
					</form.Field>
					<form.Field name="expression">
						{(field) =>
							readOnly ? (
								<ExpressionEditor
									network={network}
									mode="derived"
									label={t`Expression`}
									attribute="expression"
									value={field.state.value}
									readOnly
								/>
							) : (
								<ExpressionEditor
									network={network}
									mode="derived"
									label={t`Expression`}
									attribute="expression"
									required
									value={field.state.value}
									onChange={field.handleChange}
									check={expressionCheck}
									preview={preview}
								/>
							)
						}
					</form.Field>
					<div className="flex gap-3 *:min-w-0 *:flex-1">
						<form.Field name="unit">
							{(field) => (
								<FloatingField
									label={t`Unit`}
									end={<FormulaPanelKey attribute="unit" />}
									htmlFor={`${id}-unit`}
									invalid={false}
								>
									<InputGroup className={BOXED}>
										<InputGroupInput
											id={`${id}-unit`}
											readOnly={readOnly}
											value={field.state.value}
											onChange={(event) =>
												field.handleChange(event.target.value)
											}
											className="px-3"
										/>
									</InputGroup>
								</FloatingField>
							)}
						</form.Field>
						<form.Field name="overTime">
							{(field) => (
								<FloatingField
									label={t`Over time`}
									end={<FormulaPanelKey attribute="over_time" />}
									labelId={`${id}-over-time`}
									plain
									invalid={false}
								>
									<div
										className={cn(
											BOXED,
											"flex items-center border border-input px-2",
										)}
									>
										<ToggleGroup
											aria-labelledby={`${id}-over-time`}
											disabled={readOnly}
											value={field.state.value ? [field.state.value] : []}
											onValueChange={([next]) =>
												field.handleChange(
													next === "sum" || next === "mean" ? next : null,
												)
											}
										>
											<ToggleGroupItem value="sum">{t`Sum`}</ToggleGroupItem>
											<ToggleGroupItem value="mean">{t`Average`}</ToggleGroupItem>
										</ToggleGroup>
									</div>
								</FloatingField>
							)}
						</form.Field>
					</div>
				</div>
			</ScrollArea>
			{!readOnly && (
				<DrawerFooter className="flex-row justify-end pt-4">
					<DrawerClose render={<Button type="button" variant="outline" />}>
						{t`Cancel`}
					</DrawerClose>
					<Button type="submit" disabled={!canApply}>
						{t`Apply to chart`}
					</Button>
				</DrawerFooter>
			)}
		</form>
	);
}

// The field's key, as the component panel prints an attribute's beside its label.
function FormulaPanelKey({ attribute }: { attribute: string }) {
	return (
		<span className="truncate font-mono text-foreground-faint text-xs">
			{attribute}
		</span>
	);
}
