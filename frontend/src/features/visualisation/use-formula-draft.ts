import { useEffect, useRef, useState } from "react";
import { APPLIED_TINT } from "@/features/visualisation/constants";

export type FormulaDraft = ReturnType<typeof useFormulaDraft>;

/**
 * The formula a card's Value row has open, if any. `valueId` is the Value list's id;
 * a change of `owner` (another component, a reset) drops the draft.
 */
export function useFormulaDraft(valueId: string, owner: string) {
	const [writing, setWriting] = useState<string>();
	const [naming, setNaming] = useState("");
	const [unit, setUnit] = useState("");
	// Each open starts a fresh draft, even a second Write a formula… in a row.
	const [session, setSession] = useState(0);
	// Leaving the formula unmounts the focused box, so focus goes back to what opened it:
	// Edit formula, or the Value list for Write a formula… and for Apply.
	const opener = useRef(valueId);
	const closing = useRef(false);
	const close = () => {
		closing.current = true;
		setWriting(undefined);
	};
	useEffect(() => {
		if (writing !== undefined || !closing.current) return;
		closing.current = false;
		document.getElementById(opener.current)?.focus();
	}, [writing]);
	// Apply tints the Value row for a moment, to show where the formula landed.
	// A count, so a second Apply inside the tint restarts it.
	const [applied, setApplied] = useState(0);
	useEffect(() => {
		if (applied === 0) return;
		const timer = setTimeout(() => setApplied(0), APPLIED_TINT);
		return () => clearTimeout(timer);
	}, [applied]);
	const [draftOwner, setDraftOwner] = useState(owner);
	if (draftOwner !== owner) {
		setDraftOwner(owner);
		if (writing !== undefined) closing.current = true;
		setWriting(undefined);
	}
	return {
		writing,
		naming,
		unit,
		session,
		tinted: applied > 0,
		open: (expression: string, from: string, name = "", unit = "") => {
			opener.current = from;
			setSession((count) => count + 1);
			setWriting(expression);
			setNaming(name);
			setUnit(unit);
		},
		close,
		/** Closes on Apply, back to the Value list, and tints the row. */
		land: () => {
			opener.current = valueId;
			close();
			setApplied((count) => count + 1);
		},
	};
}
