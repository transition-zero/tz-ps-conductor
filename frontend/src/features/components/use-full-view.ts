import { useLingui } from "@lingui/react/macro";
import { useEffect, useRef, useState } from "react";
import { inGridPopup } from "@/components/data-grid";
import { inPlaceDialogClass } from "@/features/drafts/use-save-shortcut";
import { trapTab } from "@/lib/trap-tab";
import { cn } from "@/lib/utils";
import { useToastContainer } from "@/ui/toast";

/**
 * A grid's full view: its region covers the page as a modal dialog named for `label`,
 * Tab stays in it, and an Escape that no form, menu, dialog, field or grid popup takes
 * closes it. Spread `region` on the element that holds the grid.
 */
export function useFullView(label: string) {
	const { t } = useLingui();
	const [full, setFull] = useState(false);
	const ref = useRef<HTMLDivElement>(null);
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
					if (!event.defaultPrevented) setFull(false);
				});
		};
		document.addEventListener("keydown", keys);
		return () => document.removeEventListener("keydown", keys);
	}, [full]);
	return {
		full,
		setFull,
		ref,
		region: {
			ref,
			...(full && {
				role: "dialog",
				"data-full-view": "",
				"aria-modal": true,
				"aria-label": t`${label}, full view`,
			}),
			className: cn(
				"flex min-h-0 flex-1 flex-col",
				full && ["fixed inset-0 z-50 bg-background p-3", inPlaceDialogClass],
			),
		},
	};
}
