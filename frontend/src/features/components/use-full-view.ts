import { useLingui } from "@lingui/react/macro";
import {
	useCallback,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { inGridPopup } from "@/components/data-grid";
import { inPlaceDialogClass } from "@/features/drafts/use-save-shortcut";
import type { UsageEvents } from "@/features/product-tips/events";
import { track } from "@/features/product-tips/track";
import { trapTab } from "@/lib/trap-tab";
import { cn } from "@/lib/utils";
import { useToastContainer } from "@/ui/toast";

/**
 * A grid's full view: its region covers the page as a modal dialog named for `label`,
 * Tab stays in it, and an Escape that no form, menu, dialog, field or grid popup takes
 * closes it. Spread `region` on the element that holds the grid, and put `trigger` on
 * the button that opens it, which takes focus back on the way out. `enter` is that
 * button's and `exit` the exit bar's, as the events they send say.
 */
export function useFullView(
	label: string,
	where: UsageEvents["full_view_toggled"]["where"],
) {
	const { t } = useLingui();
	const [full, setFull] = useState(false);
	const ref = useRef<HTMLDivElement>(null);
	const trigger = useRef<HTMLButtonElement>(null);
	const enter = useCallback(() => {
		setFull(true);
		track("full_view_toggled", { open: "yes", where, via: "button" });
	}, [where]);
	const exit = useCallback(() => {
		setFull(false);
		track("full_view_toggled", { open: "no", where, via: "exit_bar" });
	}, [where]);
	const was = useRef(full);
	useLayoutEffect(() => {
		if (was.current === full) return;
		was.current = full;
		(full ? ref : trigger).current?.focus();
	}, [full]);
	useToastContainer(full ? ref : undefined);
	useEffect(() => {
		if (!full) return;
		// A search box takes an Escape only to clear its text, and says so by preventing
		// its default.
		const keys = (event: KeyboardEvent) => {
			const region = ref.current;
			if (event.key === "Tab" && region !== null) trapTab(region, event);
			const owner =
				event.target instanceof Element
					? event.target.closest(
							'form, [role="menu"], [role="dialog"], input:not([type="checkbox"]):not([type="radio"]):not([type="search"]), textarea',
						)
					: null;
			const taken =
				inGridPopup(event.target) || (owner !== null && owner !== region);
			// The grid takes its keys after the document hears them, so this waits for it.
			if (event.key === "Escape" && !taken)
				setTimeout(() => {
					if (event.defaultPrevented) return;
					setFull(false);
					track("full_view_toggled", { open: "no", where, via: "escape" });
				});
		};
		document.addEventListener("keydown", keys);
		return () => document.removeEventListener("keydown", keys);
	}, [full, where]);
	return {
		full,
		enter,
		exit,
		ref,
		trigger,
		region: {
			ref,
			...(full && {
				tabIndex: -1,
				role: "dialog",
				"data-full-view": "",
				"aria-modal": true,
				"aria-label": t`${label}, full view`,
			}),
			className: cn(
				"flex min-h-0 flex-1 flex-col outline-none",
				full && ["fixed inset-0 z-50 bg-background", inPlaceDialogClass],
			),
		},
	};
}
