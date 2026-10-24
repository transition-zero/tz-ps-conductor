// Not shadcn CLI output: hand-written under the rule in frontend/CLAUDE.md. PageBody,
// the page's scrolling column; PageHeader, the page's title, details and actions;
// PageSection, a section named by its own heading; SectionLabel, the small uppercase
// label over a list. `shadcn add` never touches it.
import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { cn } from "cn";
import {
	type ComponentProps,
	createContext,
	type ReactNode,
	useContext,
	useId,
} from "react";
import { createPortal } from "react-dom";

/** Where a shell shows the page's header: its actions beside the breadcrumbs and its
 * subtitles as one line under them. The title is then a heading for assistive
 * technology only, since the breadcrumbs name the page. With no slots, as in a test of
 * one page, the header renders in place as a title row. */
export interface PageHeaderSlots {
	actions: HTMLElement | null;
	details: HTMLElement | null;
}

const PageHeaderSlotsContext = createContext<PageHeaderSlots | undefined>(
	undefined,
);

const PageHeaderSlotsProvider = PageHeaderSlotsContext.Provider;

function inSlot(target: HTMLElement | null, content: ReactNode) {
	return target === null ? null : createPortal(content, target);
}

function PageBody({ className, ...props }: ComponentProps<"div">) {
	return (
		<div
			data-slot="page-body"
			className={cn(
				"flex min-h-0 flex-1 flex-col gap-4 overflow-auto p-4",
				className,
			)}
			{...props}
		/>
	);
}

function PageHeader({ className, ...props }: ComponentProps<"div">) {
	const slots = useContext(PageHeaderSlotsContext);
	return (
		<div
			data-slot="page-header"
			className={
				slots !== undefined
					? "contents"
					: cn(
							"flex min-h-9 flex-col gap-2 @xl/main:flex-row @xl/main:items-center @xl/main:justify-between",
							className,
						)
			}
			{...props}
		/>
	);
}

function PageHeaderHeading({ className, ...props }: ComponentProps<"div">) {
	const slots = useContext(PageHeaderSlotsContext);
	return (
		<div
			data-slot="page-header-heading"
			className={
				slots !== undefined
					? "contents"
					: cn("flex min-w-0 flex-col gap-1", className)
			}
			{...props}
		/>
	);
}

function PageHeaderTitle({ className, ...props }: ComponentProps<"h1">) {
	const slots = useContext(PageHeaderSlotsContext);
	return (
		<h1
			data-slot="page-header-title"
			className={
				slots !== undefined
					? "sr-only"
					: cn("truncate font-medium text-xl @md/main:text-2xl", className)
			}
			{...props}
		/>
	);
}

function PageHeaderSubtitle({ className, ...props }: ComponentProps<"div">) {
	const slots = useContext(PageHeaderSlotsContext);
	const subtitle = (
		<div
			data-slot="page-header-subtitle"
			className={cn("text-muted-foreground text-sm", className)}
			{...props}
		/>
	);
	return slots === undefined ? subtitle : inSlot(slots.details, subtitle);
}

function PageHeaderActions({ className, ...props }: ComponentProps<"div">) {
	const slots = useContext(PageHeaderSlotsContext);
	const actions = (
		<div
			data-slot="page-header-actions"
			className={cn("flex shrink-0 items-center gap-2", className)}
			{...props}
		/>
	);
	return slots === undefined ? actions : inSlot(slots.actions, actions);
}

function PageSection({
	title,
	actions,
	className,
	children,
	...props
}: Omit<ComponentProps<"section">, "title"> & {
	title: ReactNode;
	actions?: ReactNode;
}) {
	const heading = useId();
	const titled = (
		<h2 id={heading} className="font-medium">
			{title}
		</h2>
	);
	return (
		<section
			data-slot="page-section"
			aria-labelledby={heading}
			className={cn("flex flex-col gap-2", className)}
			{...props}
		>
			{actions === undefined ? (
				titled
			) : (
				<div className="flex items-center gap-3">
					{titled}
					{actions}
				</div>
			)}
			{children}
		</section>
	);
}

function SectionLabel({
	className,
	render,
	...props
}: useRender.ComponentProps<"h2">) {
	return useRender({
		defaultTagName: "h2",
		props: mergeProps<"h2">(
			{
				className: cn(
					"text-muted-foreground text-xs uppercase tracking-wide",
					className,
				),
			},
			props,
		),
		render,
		state: { slot: "section-label" },
	});
}

export {
	PageBody,
	PageHeader,
	PageHeaderActions,
	PageHeaderHeading,
	PageHeaderSlotsProvider,
	PageHeaderSubtitle,
	PageHeaderTitle,
	PageSection,
	SectionLabel,
};
