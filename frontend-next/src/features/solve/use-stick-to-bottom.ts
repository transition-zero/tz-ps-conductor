import {
	type RefCallback,
	useCallback,
	useLayoutEffect,
	useRef,
	useState,
} from "react";

// Follows once `live` has been true, so the lines that land as the log completes
// still scroll in; a log already complete when first read opens at its top.
export function useStickToBottom(live: boolean, last: number | undefined) {
	const viewport = useRef<HTMLDivElement | null>(null);
	const [pinned, setPinned] = useState(true);
	const [following, setFollowing] = useState(false);
	if (live && !following) setFollowing(true);
	const viewportRef: RefCallback<HTMLDivElement> = useCallback((element) => {
		viewport.current = element;
		if (element === null) return;
		const onScroll = () =>
			setPinned(
				element.scrollHeight - element.scrollTop - element.clientHeight < 4,
			);
		element.addEventListener("scroll", onScroll);
		return () => element.removeEventListener("scroll", onScroll);
	}, []);
	useLayoutEffect(() => {
		const element = viewport.current;
		if (following && pinned && element !== null && last !== undefined) {
			element.scrollTop = element.scrollHeight;
		}
	}, [following, pinned, last]);
	const jump = () => {
		const element = viewport.current;
		if (element !== null) element.scrollTop = element.scrollHeight;
		setPinned(true);
	};
	return { viewportRef, following, pinned, jump };
}
