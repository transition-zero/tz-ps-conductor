import {
	type LinkOptions,
	useNavigate,
	useRouter,
} from "@tanstack/react-router";

export function useFollowRename() {
	const router = useRouter();
	const navigate = useNavigate();

	return async (from: LinkOptions, to: LinkOptions, onFollow?: () => void) => {
		const oldPath = router.buildLocation(from).pathname;
		const { pathname, searchStr, hash } = router.state.location;
		if (pathname !== oldPath && !pathname.startsWith(`${oldPath}/`)) return;
		onFollow?.();
		const { publicHref } = router.buildLocation(to);
		await navigate({
			href: `${publicHref}${pathname.slice(oldPath.length)}${searchStr}${hash && `#${hash}`}`,
			replace: true,
		});
	};
}
