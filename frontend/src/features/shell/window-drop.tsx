import { useLingui } from "@lingui/react/macro";
import { type ReactNode, useEffect, useRef, useState } from "react";
import {
	type FileDrop,
	WindowDropContext,
	type WindowDropHandler,
	type WindowDropRegistry,
} from "@/features/shell/use-window-drop-handler";
import { cn } from "@/lib/utils";
import { FileUpIcon } from "@/ui/icons";
import { toast } from "@/ui/toast";

const holdsFiles = (dataTransfer: DataTransfer | null) =>
	Array.from(dataTransfer?.types ?? []).includes("Files");

// Only during the `drop` event: `items` is emptied once the event returns.
function readDrop(dataTransfer: DataTransfer): FileDrop {
	const entries = Array.from(dataTransfer.items ?? [])
		.map((item) => item.webkitGetAsEntry?.())
		.filter((entry) => entry != null);
	return { files: Array.from(dataTransfer.files), entries };
}

const dialogOpen = () =>
	document.querySelector(
		'[data-slot="dialog-content"], [data-slot="command-dialog"], [aria-modal="true"], [role="alertdialog"]',
	) !== null;

// Deepest route first; within a route, the last to register. A modal handler alone.
function handlers(registry: WindowDropRegistry): WindowDropHandler[] {
	const all = [...registry.values()];
	const modal = all.find((each) => each.handler.modal)?.handler;
	if (modal !== undefined) return [modal];
	if (dialogOpen()) return [];
	return all
		.sort((a, b) => b.depth - a.depth || b.order - a.order)
		.map((each) => each.handler);
}

const isOneFile = (drop: FileDrop) =>
	drop.files.length === 1 && !drop.entries.some((entry) => entry.isDirectory);

export function WindowDrop({ children }: { children: ReactNode }) {
	const { t } = useLingui();
	const [registry] = useState<WindowDropRegistry>(() => new Map());
	const [label, setLabel] = useState<ReactNode>();
	const depth = useRef(0);

	const deliver = (candidates: WindowDropHandler[], dropped: FileDrop) => {
		const [file] = dropped.files;
		if (file === undefined || candidates.length === 0) return;
		if (!isOneFile(dropped)) {
			candidates[0]?.onDrop(dropped);
			return;
		}
		const name = file.name.toLowerCase();
		const handler = candidates.find((each) =>
			each.accept.some((extension) => name.endsWith(extension)),
		);
		if (handler === undefined) {
			// shortcut: words two kinds at most, as no page accepts more; a third is dropped.
			const [first, second] = new Set(
				candidates.filter((each) => !each.off).flatMap((each) => each.accept),
			);
			if (first === undefined) {
				candidates[0]?.onDrop(dropped);
				return;
			}
			toast.add({
				title: t`Couldn't import ${file.name}.`,
				description:
					second === undefined
						? t`It isn't a ${first} file.`
						: t`It isn't a ${first} or ${second} file.`,
				type: "error",
			});
			return;
		}
		handler.onDrop(dropped);
	};
	const latestDeliver = useRef(deliver);
	useEffect(() => {
		latestDeliver.current = deliver;
	});

	useEffect(() => {
		const enter = (event: DragEvent) => {
			if (!holdsFiles(event.dataTransfer)) return;
			depth.current += 1;
			if (depth.current === 1) setLabel(handlers(registry)[0]?.label);
		};
		const leave = (event: DragEvent) => {
			if (!holdsFiles(event.dataTransfer)) return;
			depth.current = Math.max(0, depth.current - 1);
			if (depth.current === 0) setLabel(undefined);
		};
		// Cancelled always, so a drop that misses every handler never opens the file.
		const over = (event: DragEvent) => {
			if (holdsFiles(event.dataTransfer)) event.preventDefault();
		};
		const drop = (event: DragEvent) => {
			if (!holdsFiles(event.dataTransfer) || event.dataTransfer === null)
				return;
			event.preventDefault();
			depth.current = 0;
			setLabel(undefined);
			latestDeliver.current(handlers(registry), readDrop(event.dataTransfer));
		};
		window.addEventListener("dragenter", enter);
		window.addEventListener("dragleave", leave);
		window.addEventListener("dragover", over);
		window.addEventListener("drop", drop);
		return () => {
			window.removeEventListener("dragenter", enter);
			window.removeEventListener("dragleave", leave);
			window.removeEventListener("dragover", over);
			window.removeEventListener("drop", drop);
		};
	}, [registry]);

	return (
		<WindowDropContext.Provider value={registry}>
			{children}
			{label !== undefined && (
				<div
					aria-hidden="true"
					className="pointer-events-none fixed inset-0 z-60 bg-background/75 p-6 backdrop-blur-sm"
				>
					<div className="flex size-full flex-col items-center justify-center gap-3.5 rounded-2xl border-2 border-brand/55 border-dashed bg-brand/6">
						<span className="flex size-16 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-lg shadow-primary/30">
							<FileUpIcon className="size-7" />
						</span>
						{label}
					</div>
				</div>
			)}
		</WindowDropContext.Provider>
	);
}

export function WindowDropTitle({ children }: { children: ReactNode }) {
	return <p className="mt-1.5 text-2xl font-bold tracking-tight">{children}</p>;
}

export function WindowDropLine({
	className,
	children,
}: {
	className?: string;
	children: ReactNode;
}) {
	return (
		<p
			className={cn(
				"flex items-center gap-2 text-base text-foreground-secondary",
				className,
			)}
		>
			{children}
		</p>
	);
}

export function WindowDropTag({ children }: { children: ReactNode }) {
	return (
		<span className="inline-flex items-center gap-1.5 rounded-md border border-border-strong bg-card px-2.5 py-0.5 font-semibold text-foreground">
			{children}
		</span>
	);
}

export function WindowDropKind({ children }: { children: ReactNode }) {
	return (
		<span className="w-11 rounded-sm border border-border-strong bg-card py-0.5 text-center text-sm font-semibold text-foreground">
			{children}
		</span>
	);
}

export function WindowDropNote({ children }: { children: ReactNode }) {
	return <p className="text-sm text-foreground-faint">{children}</p>;
}
