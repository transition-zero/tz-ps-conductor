import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "cn";
import type * as React from "react";

function Table({ className, ...props }: React.ComponentProps<"table">) {
	return (
		<div
			data-slot="table-container"
			className="relative w-fit max-w-full overflow-x-auto rounded-panel border border-border bg-card"
		>
			<table
				data-slot="table"
				className={cn("caption-bottom text-sm", className)}
				{...props}
			/>
		</div>
	);
}

function TableHeader({ className, ...props }: React.ComponentProps<"thead">) {
	return (
		<thead
			data-slot="table-header"
			className={cn("[&_tr]:border-b [&_tr]:hover:bg-transparent", className)}
			{...props}
		/>
	);
}

function TableBody({ className, ...props }: React.ComponentProps<"tbody">) {
	return (
		<tbody
			data-slot="table-body"
			className={cn("[&_tr:last-child]:border-0", className)}
			{...props}
		/>
	);
}

function TableFooter({ className, ...props }: React.ComponentProps<"tfoot">) {
	return (
		<tfoot
			data-slot="table-footer"
			className={cn(
				"border-t bg-muted/50 font-medium [&>tr]:last:border-b-0",
				className,
			)}
			{...props}
		/>
	);
}

function TableRow({ className, ...props }: React.ComponentProps<"tr">) {
	return (
		<tr
			data-slot="table-row"
			className={cn(
				"border-b border-border bg-card transition-colors hover:bg-accent has-aria-expanded:bg-accent data-[state=selected]:bg-brand/7",
				className,
			)}
			{...props}
		/>
	);
}

const tableCellVariants = cva("align-middle whitespace-nowrap", {
	variants: {
		kind: {
			check: "w-10 ps-4 pe-0 [&>*]:align-middle",
			left: "ps-3 pe-4 text-start",
			name: "ps-3 pe-4 text-start text-sm font-medium text-foreground",
			right: "ps-3 pe-4 text-end tabular-nums",
		},
	},
	defaultVariants: { kind: "left" },
});

function TableHead({
	className,
	kind = "left",
	...props
}: React.ComponentProps<"th"> & {
	kind?: "check" | "left" | "right";
}) {
	return (
		<th
			data-slot="table-head"
			data-kind={kind}
			className={cn(
				tableCellVariants({ kind }),
				"h-11 text-[13px] font-semibold text-foreground-secondary [&_svg]:inline [&_svg]:size-3 [&_svg]:align-[-1px]",
				className,
			)}
			{...props}
		/>
	);
}

function TableGroupHead({
	className,
	banded = false,
	...props
}: React.ComponentProps<"th"> & { banded?: boolean }) {
	return (
		<th
			data-slot="table-group-head"
			data-banded={banded || undefined}
			scope="colgroup"
			className={cn(
				"h-11 ps-3 pe-4 text-start align-middle text-[13px] font-semibold whitespace-nowrap text-foreground-secondary data-banded:border-b-2 data-banded:border-foreground-faint",
				className,
			)}
			{...props}
		/>
	);
}

function TableCell({
	className,
	kind = "left",
	...props
}: React.ComponentProps<"td"> & VariantProps<typeof tableCellVariants>) {
	return (
		<td
			data-slot="table-cell"
			data-kind={kind}
			className={cn(
				"h-row text-[13px] text-foreground",
				tableCellVariants({ kind }),
				className,
			)}
			{...props}
		/>
	);
}

function TableActions({ className, ...props }: React.ComponentProps<"td">) {
	return (
		<td
			data-slot="table-actions"
			className={cn("h-row w-12 pe-3 text-end align-middle", className)}
			{...props}
		/>
	);
}

function TableCaption({
	className,
	...props
}: React.ComponentProps<"caption">) {
	return (
		<caption
			data-slot="table-caption"
			className={cn("mt-4 text-sm text-muted-foreground", className)}
			{...props}
		/>
	);
}

export {
	Table,
	TableActions,
	TableBody,
	TableCaption,
	TableCell,
	TableFooter,
	TableGroupHead,
	TableHead,
	TableHeader,
	TableRow,
};
