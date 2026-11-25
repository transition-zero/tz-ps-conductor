import { useLingui } from "@lingui/react/macro";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import { CHIP } from "@/features/workflows/constants";
import type { Scope } from "@/features/workflows/layout";
import { ReferenceMenu } from "@/features/workflows/reference-menu";
import { Choice, ValueControl } from "@/features/workflows/value-control";
import {
	buildReferenceValue,
	formatReference,
	isValueObject,
	readReference,
} from "@/features/workflows/values";
import { cn } from "@/lib/utils";
import { PlusIcon, XIcon } from "@/ui/icons";

const OPERATORS = ["<", "<=", ">", ">=", "==", "!="] as const;
const NUMBER = { kind: "number", is_optional: false } as const;
const BOOLEAN = { kind: "boolean", is_optional: false } as const;

type Join = "$all" | "$any";

/**
 * A loop's or a branch's test as a small sentence: what it reads, how it compares, and
 * with what, each part joined by "and" or "or", and any part turned with "not".
 */
export function ConditionEditor({
	value,
	scope,
	label,
	placeholder,
	isRefused,
	onChange,
}: {
	value: WorkflowValue | null;
	scope: Scope;
	label: string;
	placeholder?: string;
	isRefused?: boolean;
	onChange: (value: WorkflowValue | null) => void;
}) {
	const { t } = useLingui();
	if (isValueObject(value)) {
		for (const join of ["$all", "$any"] as const) {
			const parts = value[join];
			if (Array.isArray(parts))
				return (
					<Joined
						join={join}
						parts={parts as (WorkflowValue | null)[]}
						scope={scope}
						label={label}
						onChange={onChange}
					/>
				);
		}
	}
	return (
		<span className="group/condition inline-flex items-center gap-1">
			<Test
				value={value}
				scope={scope}
				label={label}
				placeholder={placeholder}
				isRefused={isRefused}
				onChange={onChange}
			/>
			{value !== null && (
				<button
					type="button"
					aria-label={t`Add another test to ${label}`}
					onClick={() => onChange({ $all: [value, null] })}
					className={cn(
						CHIP,
						"w-0 overflow-hidden px-0 text-foreground-faint opacity-0 transition-all group-focus-within/condition:w-auto group-focus-within/condition:px-1.5 group-focus-within/condition:opacity-100 group-hover/condition:w-auto group-hover/condition:px-1.5 group-hover/condition:opacity-100 hover:bg-accent hover:text-foreground motion-reduce:transition-none",
					)}
				>
					<PlusIcon className="size-3" />
					{t`and`}
				</button>
			)}
		</span>
	);
}

function Joined({
	join,
	parts,
	scope,
	label,
	onChange,
}: {
	join: Join;
	parts: (WorkflowValue | null)[];
	scope: Scope;
	label: string;
	onChange: (value: WorkflowValue | null) => void;
}) {
	const { t } = useLingui();
	const words: Record<Join, string> = { $all: t`and`, $any: t`or` };
	const write = (next: (WorkflowValue | null)[]) =>
		onChange(next.length === 1 ? (next[0] ?? null) : { [join]: next });
	const keyed = parts.map((part, at) => ({
		part,
		at,
		key: `${at}:${JSON.stringify(part)}`,
	}));
	return (
		<span className="inline-flex flex-wrap items-center gap-1">
			{keyed.map(({ part, at, key }) => (
				<span key={key} className="group/part inline-flex items-center gap-1">
					{at > 0 && (
						<Choice
							label={t`Join the tests of ${label}`}
							shown={words[join]}
							choices={(["$all", "$any"] as const).map((held) => ({
								key: held,
								label: words[held],
								onSelect: () => onChange({ [held]: parts }),
							}))}
						/>
					)}
					<Test
						value={part}
						scope={scope}
						label={label}
						onChange={(next) =>
							write(parts.map((held, index) => (index === at ? next : held)))
						}
					/>
					<button
						type="button"
						aria-label={t`Remove this test from ${label}`}
						onClick={() => write(parts.filter((_, index) => index !== at))}
						className="grid h-4 w-0 place-items-center overflow-hidden rounded-sm text-foreground-faint opacity-0 transition-all group-focus-within/part:w-4 group-focus-within/part:opacity-100 group-hover/part:w-4 group-hover/part:opacity-100 hover:text-foreground motion-reduce:transition-none"
					>
						<XIcon className="size-3" />
					</button>
				</span>
			))}
			<button
				type="button"
				aria-label={t`Add another test to ${label}`}
				onClick={() => write([...parts, null])}
				className={cn(
					CHIP,
					"text-foreground-faint hover:bg-accent hover:text-foreground",
				)}
			>
				<PlusIcon className="size-3" />
				{words[join]}
			</button>
		</span>
	);
}

/** One test: what it reads, then "is true", or an operator and what it compares with. */
function Test({
	value,
	scope,
	label,
	placeholder,
	isRefused,
	onChange,
}: {
	value: WorkflowValue | null;
	scope: Scope;
	label: string;
	placeholder?: string;
	isRefused?: boolean;
	onChange: (value: WorkflowValue | null) => void;
}) {
	const { t } = useLingui();
	const negated = isValueObject(value) && "$not" in value;
	const inner =
		(negated ? (value as { $not: WorkflowValue }).$not : value) ?? null;
	const wrap = (next: WorkflowValue | null) =>
		onChange(negated && next !== null ? { $not: next } : next);
	const notToggle = (
		<button
			type="button"
			aria-pressed={negated}
			aria-label={t`Turn ${label} around`}
			onClick={() => onChange(negated ? inner : { $not: inner })}
			className={cn(
				CHIP,
				negated
					? "bg-brand-soft font-semibold text-brand"
					: "w-0 overflow-hidden px-0 text-foreground-faint group-focus-within/test:w-auto group-focus-within/test:px-1.5 group-hover/test:w-auto group-hover/test:px-1.5 hover:bg-accent",
			)}
		>
			{t`not`}
		</button>
	);
	if (inner === null)
		return (
			<ReferenceMenu
				scope={scope}
				wants={BOOLEAN}
				label={label}
				onPick={(next) => wrap(buildReferenceValue(next))}
				className={cn(
					CHIP,
					"border border-dashed border-border-strong text-foreground-faint hover:bg-accent",
					isRefused && "border-destructive text-destructive",
				)}
			>
				{placeholder ?? t`choose a test`}
			</ReferenceMenu>
		);
	const compare =
		isValueObject(inner) && isValueObject(inner.$compare)
			? (inner.$compare as {
					left: WorkflowValue;
					operator: string;
					right: WorkflowValue;
				})
			: undefined;
	const left = compare === undefined ? inner : compare.left;
	const leftReference = readReference(left);
	const previous =
		compare !== undefined &&
		isValueObject(compare.right) &&
		"$previous" in compare.right
			? readReference(compare.right.$previous)
			: undefined;
	const operatorWords: Record<string, string> = {
		"": t`is true`,
		"<": "<",
		"<=": "≤",
		">": ">",
		">=": "≥",
		"==": "=",
		"!=": "≠",
	};
	const setCompare = (
		patch: Partial<{
			left: WorkflowValue;
			operator: string;
			right: WorkflowValue;
		}>,
	) =>
		wrap({
			$compare: {
				left: compare?.left ?? left,
				operator: compare?.operator ?? "<",
				right: compare?.right ?? 0,
				...patch,
			},
		});
	return (
		<span className="group/test inline-flex items-center gap-1">
			{notToggle}
			{readReference(left) !== undefined || compare !== undefined ? (
				<ValueControl
					type={compare === undefined ? BOOLEAN : NUMBER}
					value={left ?? undefined}
					scope={scope}
					label={t`What ${label} reads`}
					isRefused={isRefused}
					onChange={(next) =>
						compare === undefined
							? wrap(next ?? null)
							: setCompare({ left: next ?? 0 })
					}
				/>
			) : (
				<span className="font-mono text-xs">{JSON.stringify(left)}</span>
			)}
			<Choice
				label={t`How ${label} compares`}
				className={
					compare === undefined
						? "bg-transparent px-0.5 text-foreground-faint"
						: undefined
				}
				shown={
					compare === undefined
						? ""
						: (operatorWords[compare.operator] ?? compare.operator)
				}
				choices={["", ...OPERATORS].map((operator) => ({
					key: operator || "true",
					label: operatorWords[operator] ?? operator,
					onSelect: () =>
						operator === ""
							? wrap(compare?.left ?? left)
							: setCompare({ operator }),
				}))}
			/>
			{compare !== undefined &&
				(previous !== undefined ? (
					<button
						type="button"
						aria-label={t`Compare ${label} with a number instead`}
						onClick={() => setCompare({ right: 0 })}
						className={cn(CHIP, "border border-border-strong hover:bg-accent")}
					>
						<span className="font-mono">{formatReference(previous)}</span>
						{t`in the pass before`}
						<XIcon className="size-3 text-foreground-faint" />
					</button>
				) : (
					<>
						<ValueControl
							type={NUMBER}
							value={compare.right ?? undefined}
							scope={scope}
							label={t`What ${label} compares with`}
							onChange={(next) => setCompare({ right: next ?? 0 })}
						/>
						{leftReference?.kind === "output" && (
							<button
								type="button"
								onClick={() => setCompare({ right: { $previous: left } })}
								className={cn(
									CHIP,
									"w-0 overflow-hidden px-0 text-foreground-faint group-focus-within/test:w-auto group-focus-within/test:px-1.5 group-hover/test:w-auto group-hover/test:px-1.5 hover:bg-accent",
								)}
							>
								{t`or the pass before`}
							</button>
						)}
					</>
				))}
		</span>
	);
}
