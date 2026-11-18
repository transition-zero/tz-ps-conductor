import { CaretRightIcon } from "@phosphor-icons/react";
import { cn } from "cn";
import {
	type ComponentProps,
	type Dispatch,
	type ReactNode,
	type RefObject,
	type SetStateAction,
	useEffect,
	useState,
} from "react";
import { formatCount } from "#/lib/format-number";

// A node is current while `current` is true or a string; a different string, such as
// the next page beneath it, opens it again after the reader closed it.
export function useOpenWhen(
	current: boolean | string | undefined,
): [boolean, Dispatch<SetStateAction<boolean>>] {
	const isCurrent = current !== false && current !== undefined;
	const [open, setOpen] = useState(isCurrent);
	useEffect(() => {
		if (current !== false && current !== undefined) {
			setOpen(true);
		}
	}, [current]);
	return [open, setOpen];
}

// Fires when the row becomes current, not on every render, so a reader who scrolls
// the rail is not pulled back.
export function useScrollIntoViewWhenCurrent(
	ref: RefObject<HTMLElement | null>,
	current: boolean,
) {
	useEffect(() => {
		if (current) {
			ref.current?.scrollIntoView({ block: "nearest" });
		}
	}, [ref, current]);
}

export function TreeToggle({
	open,
	onOpenChange,
	label,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	label: string;
}) {
	return (
		<button
			type="button"
			aria-expanded={open}
			aria-label={`${open ? "Collapse" : "Expand"} ${label}`}
			onClick={() => onOpenChange(!open)}
			className="grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-sidebar-accent"
		>
			<CaretRightIcon
				className={cn("size-3 transition-transform", open && "rotate-90")}
			/>
		</button>
	);
}

export function TreeCount({
	count,
	one,
	many = `${one}s`,
	className,
	...props
}: ComponentProps<"span"> & { count: number; one: string; many?: string }) {
	return (
		<span
			className={cn("text-muted-foreground text-xs tabular-nums", className)}
			{...props}
		>
			{formatCount(count)}
			<span className="sr-only"> {count === 1 ? one : many}</span>
		</span>
	);
}

// The row's actions trigger sits over its count and replaces it only while the pointer
// is on the count, so hovering a child row leaves its parent's count in place.
// `relative` holds the trigger's enlarged touch target to this slot; without it the target
// covers the whole row below `md`.
export function TreeCountActions({
	count,
	one,
	actions,
}: {
	count: number | undefined;
	one: string;
	actions: ReactNode;
}) {
	return (
		<span className="group/count relative grid min-w-7 shrink-0 place-items-center *:[grid-area:1/1]">
			{count !== undefined && (
				<TreeCount
					count={count}
					one={one}
					className="group-hover/count:invisible group-has-[:focus-visible]/count:invisible group-has-[[aria-expanded=true]]/count:invisible max-md:invisible"
				/>
			)}
			{actions}
		</span>
	);
}

export const TREE_COUNT_ACTION =
	"static opacity-0 group-hover/count:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100 max-md:opacity-100";

export function TreeMessage({ children }: { children: ReactNode }) {
	return (
		<li className="px-2 py-1 text-muted-foreground text-xs">{children}</li>
	);
}
