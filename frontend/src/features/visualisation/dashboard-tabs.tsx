import { PointerActivationConstraints, PointerSensor } from "@dnd-kit/dom";
import { RestrictToElement } from "@dnd-kit/dom/modifiers";
import { DragDropProvider } from "@dnd-kit/react";
import { isSortable, useSortable } from "@dnd-kit/react/sortable";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { UsageEvents } from "@/features/product-tips/events";
import { track } from "@/features/product-tips/track";
import { dashboardLink } from "@/features/shell/tab-links";
import {
	copyName,
	newDashboardName,
} from "@/features/visualisation/dashboards";
import type { Dashboard } from "@/features/visualisation/model";
import type { dashboardActions } from "@/features/visualisation/use-dashboards";
import { dropLineSide } from "@/features/visualisation/utils";
import { problemOf } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { Editable, EditableInput } from "@/ui/editable";
import {
	ChevronFirstIcon,
	ChevronLastIcon,
	ChevronLeftIcon,
	ChevronRightIcon,
	EllipsisIcon,
	LayoutDashboardIcon,
	PlusIcon,
} from "@/ui/icons";
import { Tabs, TabsList, TabsTrigger } from "@/ui/tabs";
import { toast } from "@/ui/toast";

// A press that moves this far drags the tab; a shorter one is a click that opens it.
const DRAG_DISTANCE = 5;
// The room the open tab leaves at its end for its menu, in pixels.
const MENU_ROOM = 28;
// A tab is dragged by the pointer only: Space and Enter open it, and its menu moves it.
const TAB_SENSORS = [
	PointerSensor.configure({
		activationConstraints: [
			new PointerActivationConstraints.Distance({ value: DRAG_DISTANCE }),
		],
	}),
];

export interface DashboardTabsProps {
	project: string;
	name: string;
	version?: string;
	/** Every dashboard, those hidden included. */
	dashboards: readonly Dashboard[];
	/** Whether the version holds a solve's results; with none, those that show results are hidden. */
	solved: boolean;
	/** The id of the dashboard shown. */
	active: string | undefined;
	actions: ReturnType<typeof dashboardActions>;
	/** Whether a change waits to be saved, or was refused. */
	state: "saving" | "unsaved" | "saved";
}

type RenameVia = UsageEvents["dashboard_renamed"]["via"];

export function DashboardTabs({
	project,
	name,
	version,
	dashboards: all,
	solved,
	active,
	actions,
	state,
}: DashboardTabsProps) {
	const { t } = useLingui();
	const navigate = useNavigate();
	const [renaming, setRenaming] = useState<string>();
	const renamingVia = useRef<RenameVia>(undefined);
	const startRenaming = (id: string, via: RenameVia) => {
		renamingVia.current = via;
		setRenaming(id);
	};
	// The tab being dragged and the place it would land.
	const [dragged, setDragged] = useState<{ id: string; at: number }>();
	const list = useRef<HTMLDivElement>(null);
	const [overflows, setOverflows] = useState(false);
	const dashboards = all.filter(
		({ needs_results }) => solved || !needs_results,
	);
	const ids = dashboards.map(({ id }) => id);
	const names = all.map((each) => each.name);
	// A reorder moves the tabs shown, and leaves a hidden one where it was.
	const reorder = async (
		order: readonly string[],
		via: UsageEvents["dashboard_reordered"]["via"],
	) => {
		let at = 0;
		await actions.reorder(
			all.map(({ id }) => (ids.includes(id) ? (order[at++] ?? id) : id)),
		);
		track("dashboard_reordered", { via });
	};
	const shown = dashboards.find(({ id }) => id === active);
	const keptBeforeSolve = (dashboard: Dashboard) =>
		!dashboard.needs_results &&
		all.filter(({ needs_results }) => !needs_results).length === 1;

	useLayoutEffect(() => {
		const element = list.current;
		if (element === null) return;
		const measure = () =>
			setOverflows(element.scrollWidth > element.clientWidth);
		measure();
		const observer = new ResizeObserver(measure);
		const watch = () => {
			observer.observe(element);
			for (const tab of element.children) observer.observe(tab);
		};
		watch();
		// A tab added or removed resizes the list.
		const added = new MutationObserver(() => {
			watch();
			measure();
		});
		added.observe(element, { childList: true });
		return () => {
			observer.disconnect();
			added.disconnect();
		};
	}, []);
	const bar = useRef<HTMLDivElement>(null);
	const at = ids.indexOf(active ?? "");
	// The open tab's menu sits outside the tablist, which may hold tabs alone, over the
	// room its tab leaves for it.
	const [menuAt, setMenuAt] = useState<number>();
	useLayoutEffect(() => {
		const element = list.current;
		if (element === null || active === undefined || renaming === active) {
			setMenuAt(undefined);
			return;
		}
		const place = () => {
			const tab = element.querySelector(
				`[data-dashboard="${CSS.escape(active)}"]`,
			);
			const from = bar.current?.getBoundingClientRect();
			const edge = element.getBoundingClientRect();
			const box = tab?.getBoundingClientRect();
			if (!box || !from) return setMenuAt(undefined);
			const left = box.right - MENU_ROOM;
			setMenuAt(
				edge.width > 0 && (left < edge.left - 1 || box.right > edge.right + 1)
					? undefined
					: left - from.left,
			);
		};
		place();
		const observer = new ResizeObserver(place);
		const watch = () => {
			observer.observe(element);
			for (const tab of element.children) observer.observe(tab);
		};
		watch();
		const moved = new MutationObserver(() => {
			watch();
			place();
		});
		moved.observe(element, { childList: true });
		element.addEventListener("scroll", place);
		return () => {
			observer.disconnect();
			moved.disconnect();
			element.removeEventListener("scroll", place);
		};
	}, [active, renaming]);
	// Again once the tabs are found not to fit, which is known only after they are laid out.
	useEffect(() => {
		if (active === undefined || !overflows) return;
		list.current
			?.querySelector(`[data-dashboard="${CSS.escape(active)}"]`)
			?.scrollIntoView({ block: "nearest", inline: "nearest" });
	}, [active, overflows]);

	const open = (id: string) =>
		navigate(dashboardLink(project, name, version ?? null, id));
	const failed = (title: string) => (error: unknown) => {
		toast.add({
			title,
			description: problemOf(error)?.detail,
			type: "error",
		});
	};
	const add = async () => {
		try {
			const created = await actions.add(newDashboardName(names), []);
			track("dashboard_added");
			await open(created.id);
			startRenaming(created.id, undefined);
		} catch (error) {
			failed(t`The dashboard was not added`)(error);
		}
	};
	const duplicate = async (dashboard: Dashboard) => {
		try {
			const created = await actions.add(
				copyName(dashboard.name, names),
				dashboard.cards,
				{ needsResults: dashboard.needs_results },
			);
			track("dashboard_duplicated");
			await open(created.id);
		} catch (error) {
			failed(t`The dashboard was not duplicated`)(error);
		}
	};
	const move = (id: string, by: -1 | 1) => {
		const from = ids.indexOf(id);
		const order = ids.filter((each) => each !== id);
		order.splice(from + by, 0, id);
		reorder(order, "menu").catch(failed(t`The dashboards were not reordered`));
	};
	const remove = async (dashboard: Dashboard) => {
		const shownAt = ids.indexOf(dashboard.id);
		const beside = dashboards[shownAt - 1] ?? dashboards[shownAt + 1];
		const at = all.indexOf(dashboard);
		if (beside === undefined) return;
		try {
			if (dashboard.id === active) await open(beside.id);
			await actions.remove(dashboard.id);
		} catch (error) {
			failed(t`The dashboard was not deleted`)(error);
			return;
		}
		track("dashboard_deleted");
		const deleted = dashboard.name;
		const toastId: string = toast.add({
			title: t`Deleted ${deleted}`,
			actionProps: {
				children: t`Undo`,
				onClick: () => {
					toast.close(toastId);
					actions
						.add(dashboard.name, dashboard.cards, {
							at,
							needsResults: dashboard.needs_results,
							layout: dashboard.layout,
						})
						.then((restored) => {
							track("dashboard_delete_undone");
							return open(restored.id);
						})
						.catch(failed(t`The dashboard was not brought back`));
				},
			},
		});
	};
	const scroll = (to: "first" | "previous" | "next" | "last") => {
		const element = list.current;
		if (element === null) return;
		const step = element.clientWidth / 2;
		element.scrollTo({
			left:
				to === "first"
					? 0
					: to === "last"
						? element.scrollWidth
						: element.scrollLeft + (to === "next" ? step : -step),
			behavior: "smooth",
		});
	};
	const count = shown?.cards.length ?? 0;
	const dropLineOf = (id: string) => dropLineSide(ids, dragged, id);

	return (
		<div
			ref={bar}
			className="fixed inset-x-0 bottom-0 z-30 flex h-10 items-stretch gap-1 border-t bg-card ps-1 pe-3"
		>
			{overflows && (
				<div className="flex shrink-0 items-center text-foreground-secondary max-sm:hidden">
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label={t`First dashboard`}
						onClick={() => scroll("first")}
					>
						<ChevronFirstIcon />
					</Button>
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label={t`Previous dashboard`}
						onClick={() => scroll("previous")}
					>
						<ChevronLeftIcon />
					</Button>
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label={t`Next dashboard`}
						onClick={() => scroll("next")}
					>
						<ChevronRightIcon />
					</Button>
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label={t`Last dashboard`}
						onClick={() => scroll("last")}
					>
						<ChevronLastIcon />
					</Button>
				</div>
			)}
			<DragDropProvider
				// The list is a tab's height, so a tab moves only along it and stops at its ends.
				modifiers={(defaults) => [
					...defaults,
					RestrictToElement.configure({ element: () => list.current }),
				]}
				onDragStart={({ operation: { source } }) => {
					if (isSortable(source))
						setDragged({ id: String(source.id), at: source.index });
				}}
				onDragOver={({ operation: { source } }) => {
					if (isSortable(source))
						setDragged({ id: String(source.id), at: source.index });
				}}
				onDragEnd={({ operation: { source }, canceled }) => {
					setDragged(undefined);
					if (canceled || !isSortable(source)) return;
					if (source.initialIndex === source.index) return;
					const order = ids.filter((id) => id !== source.id);
					order.splice(source.index, 0, String(source.id));
					reorder(order, "drag").catch(
						failed(t`The dashboards were not reordered`),
					);
				}}
			>
				<Tabs
					value={active ?? null}
					onValueChange={(id) => {
						const opened = dashboards.find((each) => each.id === String(id));
						track("dashboard_opened", {
							default: opened?.layout == null ? "no" : "yes",
							dashboards: dashboards.length,
						});
						void open(String(id));
					}}
					className="min-w-0 flex-row gap-0"
				>
					<TabsList
						ref={list}
						variant="line"
						aria-label={t`Dashboards`}
						className={cn(
							"no-scrollbar h-full w-auto min-w-0 items-stretch justify-start gap-1 overflow-x-auto p-0",
							overflows && "scroll-fade-x",
						)}
					>
						{dashboards.map((dashboard, index) => (
							<DashboardTab
								key={dashboard.id}
								dashboard={dashboard}
								index={index}
								dropLine={dropLineOf(dashboard.id)}
								active={dashboard.id === active}
								renaming={dashboard.id === renaming}
								onRenaming={(next) =>
									setRenaming(next ? dashboard.id : undefined)
								}
								onDoubleClick={() =>
									startRenaming(dashboard.id, "double_click")
								}
								onRename={async (next) => {
									if (await actions.rename(dashboard.id, next))
										track(
											"dashboard_renamed",
											renamingVia.current ? { via: renamingVia.current } : {},
										);
								}}
							/>
						))}
					</TabsList>
				</Tabs>
				{shown && menuAt !== undefined && (
					<div
						className="absolute top-1/2 -translate-y-1/2"
						style={{ left: menuAt }}
					>
						<DashboardTabsMenu
							name={shown.name}
							onRename={() => startRenaming(shown.id, "menu")}
							onDuplicate={() => void duplicate(shown)}
							onMoveLeft={at > 0 ? () => move(shown.id, -1) : undefined}
							onMoveRight={
								at < dashboards.length - 1 ? () => move(shown.id, 1) : undefined
							}
							onRestore={
								actions.canRestore(shown)
									? () =>
											actions
												.restoreDefault(shown.id)
												.then(() => track("dashboard_defaults_restored"))
												.catch(failed(t`The default was not restored`))
									: undefined
							}
							onDelete={
								dashboards.length > 1 && !keptBeforeSolve(shown)
									? () => void remove(shown)
									: undefined
							}
							deleteRefusal={
								keptBeforeSolve(shown)
									? t`Keep one dashboard that shows before a solve`
									: undefined
							}
						/>
					</div>
				)}
			</DragDropProvider>
			{overflows && (
				<span aria-hidden className="h-5 w-px shrink-0 self-center bg-border" />
			)}
			<Button
				variant="ghost"
				size="icon-sm"
				aria-label={t`New dashboard`}
				className="shrink-0 self-center text-foreground-secondary"
				onClick={() => void add()}
			>
				<PlusIcon />
			</Button>
			<span
				role="status"
				className="ms-auto flex shrink-0 items-center ps-2 text-muted-foreground text-xs whitespace-nowrap max-sm:hidden"
			>
				{state === "saving"
					? t`Saving…`
					: state === "unsaved"
						? t`Not saved`
						: plural(count, {
								one: "# card · Saved",
								other: "# cards · Saved",
							})}
			</span>
		</div>
	);
}

function DashboardTab({
	dashboard,
	index,
	dropLine,
	active,
	renaming,
	onRenaming,
	onDoubleClick,
	onRename,
}: {
	dashboard: Dashboard;
	index: number;
	/** The side the drop line shows on, while another tab is dragged beside this one. */
	dropLine?: "start" | "end";
	active: boolean;
	renaming: boolean;
	onRenaming: (renaming: boolean) => void;
	onDoubleClick: () => void;
	onRename: (name: string) => Promise<void>;
}) {
	const { t } = useLingui();
	const refusalId = useId();
	const { id, name } = dashboard;
	const { ref, handleRef, isDragging } = useSortable({
		id,
		index,
		sensors: TAB_SENSORS,
		disabled: renaming,
	});
	const [refusal, setRefusal] = useState<string>();
	// The tabs scroll, which would clip the refusal, so it is drawn over the page at the
	// field's place.
	const field = useRef<HTMLInputElement>(null);
	const [fieldAt, setFieldAt] = useState<DOMRect>();
	useLayoutEffect(() => {
		setFieldAt(
			refusal === undefined
				? undefined
				: field.current?.getBoundingClientRect(),
		);
	}, [refusal]);
	const icon = (
		<LayoutDashboardIcon
			aria-hidden
			strokeWidth={1.75}
			className={cn("size-4 shrink-0", active && "text-brand")}
		/>
	);
	return (
		<div
			ref={ref}
			data-dashboard={id}
			className={cn(
				"relative flex shrink-0 items-center gap-2 text-foreground-secondary text-sm",
				active &&
					"-mt-px pe-8 text-foreground before:absolute before:inset-x-0 before:top-0 before:h-0.5 before:bg-brand",
				isDragging && "z-10 rounded-md bg-card shadow-float",
			)}
		>
			{dropLine && (
				<span
					aria-hidden
					data-drop-line
					className={cn(
						"pointer-events-none absolute bottom-1 h-8 w-0.5 rounded-full bg-brand",
						dropLine === "end" ? "-end-0.75" : "-start-0.75",
					)}
				/>
			)}
			<Editable
				value={name}
				editing={renaming}
				onEditingChange={(next) => {
					if (!next) setRefusal(undefined);
					onRenaming(next);
				}}
				onCancel={() => setRefusal(undefined)}
				onSubmit={async (next) => {
					setRefusal(undefined);
					try {
						await onRename(next);
					} catch (error) {
						const problem = problemOf(error);
						setRefusal(
							problem?.type === "/problems/view-exists"
								? t`Another dashboard has this name`
								: (problem?.detail ?? t`The dashboard was not renamed`),
						);
						throw error;
					}
				}}
				aria-label={t`Dashboard name`}
				className="flex h-full items-center gap-2"
			>
				{renaming ? (
					<>
						<span className="ps-3">{icon}</span>
						<EditableInput
							ref={field}
							maxLength={60}
							aria-invalid={refusal !== undefined}
							aria-describedby={refusal === undefined ? undefined : refusalId}
							className="h-6.5 w-34 bg-card px-1.5"
						/>
						{refusal !== undefined &&
							createPortal(
								<p
									id={refusalId}
									role="alert"
									style={
										fieldAt && {
											left: fieldAt.left,
											bottom: window.innerHeight - fieldAt.top,
										}
									}
									className="fixed z-50 mb-1.5 rounded-md border border-border-strong bg-popover px-2 py-1 text-destructive text-xs whitespace-nowrap shadow-float"
								>
									{refusal}
								</p>,
								document.body,
							)}
					</>
				) : (
					<TabsTrigger
						ref={handleRef}
						value={id}
						className={cn(
							"h-full flex-none gap-2 rounded-none border-0 py-0 ps-3 font-normal text-inherit after:hidden data-active:bg-transparent data-active:font-medium",
							active ? "pe-0" : "pe-3",
						)}
						onDoubleClick={onDoubleClick}
					>
						{icon}
						{name}
					</TabsTrigger>
				)}
			</Editable>
		</div>
	);
}

function DashboardTabsMenu({
	name,
	onRename,
	onDuplicate,
	onMoveLeft,
	onMoveRight,
	onRestore,
	onDelete,
	deleteRefusal,
}: {
	name: string;
	onRename: () => void;
	onDuplicate: () => void;
	onMoveLeft?: () => void;
	onMoveRight?: () => void;
	onRestore?: () => void;
	onDelete?: () => void;
	deleteRefusal?: string;
}) {
	const { t } = useLingui();
	const refusalId = useId();
	// Rename leaves the menu for the name's field, which the menu's trigger would
	// otherwise take the focus back from.
	const toField = useRef(false);
	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				render={
					<Button
						variant="ghost"
						size="icon-xs"
						aria-label={t`${name} dashboard menu`}
						className="shrink-0"
					/>
				}
			>
				<EllipsisIcon />
			</DropdownMenuTrigger>
			<DropdownMenuContent
				align="start"
				side="top"
				className="w-48"
				finalFocus={() => {
					const toTrigger = !toField.current;
					toField.current = false;
					return toTrigger;
				}}
			>
				<DropdownMenuItem
					onClick={() => {
						toField.current = true;
						onRename();
					}}
				>
					{t`Rename`}
				</DropdownMenuItem>
				<DropdownMenuItem onClick={onDuplicate}>
					{t`Duplicate`}
				</DropdownMenuItem>
				<DropdownMenuItem
					disabled={onMoveLeft === undefined}
					onClick={onMoveLeft}
				>
					{t`Move left`}
				</DropdownMenuItem>
				<DropdownMenuItem
					disabled={onMoveRight === undefined}
					onClick={onMoveRight}
				>
					{t`Move right`}
				</DropdownMenuItem>
				{onRestore && (
					<DropdownMenuItem onClick={onRestore}>
						{t`Restore default`}
					</DropdownMenuItem>
				)}
				<DropdownMenuSeparator />
				<DropdownMenuItem
					variant="destructive"
					disabled={onDelete === undefined}
					onClick={onDelete}
					aria-describedby={deleteRefusal && refusalId}
					className={cn(deleteRefusal && "data-disabled:opacity-100")}
				>
					{deleteRefusal ? (
						<>
							<span
								className="pointer-events-auto opacity-50"
								title={deleteRefusal}
							>
								{t`Delete`}
							</span>
							<span id={refusalId} hidden>
								{deleteRefusal}
							</span>
						</>
					) : (
						t`Delete`
					)}
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
