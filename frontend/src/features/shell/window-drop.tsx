import { UploadSimpleIcon } from "@phosphor-icons/react";
import { useParentMatches } from "@tanstack/react-router";
import {
	createContext,
	type ReactNode,
	useContext,
	useEffect,
	useRef,
	useState,
} from "react";
import { toast } from "sonner";
import { type FileDrop, holdsFiles, readDrop } from "#/ui/hooks/use-file-drop";

export interface WindowDropHandler {
	label: ReactNode;
	// Extensions, ignoring case. A drop of one file of another kind is refused before
	// `onDrop`; a drop of several files or a folder reaches `onDrop` whole.
	accept: readonly string[];
	onDrop: (drop: FileDrop) => void;
}

interface Registration {
	depth: number;
	order: number;
	handler: WindowDropHandler;
}

type Registry = Map<symbol, Registration>;

const RegistryContext = createContext<Registry | undefined>(undefined);

let registrations = 0;

// The handler of the deepest route that registers one wins; within a route, the last
// to register. The overlay and the drop read the handler as it is at that moment.
export function useWindowDropHandler(handler: WindowDropHandler) {
	const registry = useContext(RegistryContext);
	if (registry === undefined) {
		throw new Error("useWindowDropHandler needs a WindowDrop above it.");
	}
	const depth = useParentMatches({ select: (matches) => matches.length });
	const [key] = useState(() => Symbol("window drop handler"));
	const [order] = useState(() => {
		registrations += 1;
		return registrations;
	});

	useEffect(() => {
		registry.set(key, { depth, order, handler });
	});
	useEffect(() => () => void registry.delete(key), [registry, key]);
}

function activeHandler(registry: Registry): WindowDropHandler | undefined {
	let active: Registration | undefined;
	for (const registration of registry.values()) {
		if (
			active === undefined ||
			registration.depth > active.depth ||
			(registration.depth === active.depth && registration.order > active.order)
		) {
			active = registration;
		}
	}
	return active?.handler;
}

// There is no shared dialog state; a dialog takes its own drops.
function dialogOpen(): boolean {
	return (
		document.querySelector('[role="dialog"], [role="alertdialog"]') !== null
	);
}

function refusal(drop: FileDrop, accept: readonly string[]): File | undefined {
	const [file] = drop.files;
	if (
		file === undefined ||
		drop.files.length > 1 ||
		drop.entries.some((entry) => entry.isDirectory)
	) {
		return undefined;
	}
	const name = file.name.toLowerCase();
	return accept.some((extension) => name.endsWith(extension.toLowerCase()))
		? undefined
		: file;
}

export function WindowDrop({ children }: { children: ReactNode }) {
	const [registry] = useState<Registry>(() => new Map());
	const [label, setLabel] = useState<ReactNode>(undefined);
	const depth = useRef(0);

	useEffect(() => {
		const enter = (event: DragEvent) => {
			if (!holdsFiles(event.dataTransfer)) {
				return;
			}
			depth.current += 1;
			if (depth.current === 1 && !dialogOpen()) {
				setLabel(activeHandler(registry)?.label);
			}
		};
		const leave = (event: DragEvent) => {
			if (!holdsFiles(event.dataTransfer)) {
				return;
			}
			depth.current = Math.max(0, depth.current - 1);
			if (depth.current === 0) {
				setLabel(undefined);
			}
		};
		// Cancelled always, so a drop that misses every target never opens the file.
		const over = (event: DragEvent) => {
			if (holdsFiles(event.dataTransfer)) {
				event.preventDefault();
			}
		};
		const drop = (event: DragEvent) => {
			if (!holdsFiles(event.dataTransfer) || event.dataTransfer === null) {
				return;
			}
			event.preventDefault();
			depth.current = 0;
			setLabel(undefined);
			const handler = activeHandler(registry);
			if (handler === undefined || dialogOpen()) {
				return;
			}
			const dropped = readDrop(event.dataTransfer);
			const refused = refusal(dropped, handler.accept);
			if (refused !== undefined) {
				toast.error(`Could not import ${refused.name}.`, {
					description: `It is not a ${handler.accept.join(" or ")} file.`,
				});
				return;
			}
			handler.onDrop(dropped);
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
		<RegistryContext.Provider value={registry}>
			{children}
			{label !== undefined && (
				<div className="pointer-events-none fixed inset-0 z-50 bg-background/70 p-6 backdrop-blur-sm">
					<div className="flex size-full flex-col items-center justify-center gap-4 rounded-xl border-2 border-foreground/60 border-dashed">
						<span className="flex size-14 items-center justify-center rounded-full bg-primary text-primary-foreground">
							<UploadSimpleIcon className="size-6" />
						</span>
						<p className="text-center text-lg">{label}</p>
					</div>
				</div>
			)}
		</RegistryContext.Provider>
	);
}
