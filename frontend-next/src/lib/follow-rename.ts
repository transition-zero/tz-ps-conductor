import {
	type LinkOptions,
	useNavigate,
	useRouter,
} from "@tanstack/react-router";

export function useFollowRename() {
	const router = useRouter();
	const navigate = useNavigate();

	return async (from: LinkOptions, to: LinkOptions) => {
		const oldPath = router.buildLocation(from).pathname;
		const { pathname, searchStr, hash } = router.state.location;
		if (pathname !== oldPath && !pathname.startsWith(`${oldPath}/`)) return;
		const newPath = router.buildLocation(to).pathname;
		await navigate({
			href: `${newPath}${pathname.slice(oldPath.length)}${searchStr}${hash && `#${hash}`}`,
			replace: true,
		});
	};
}
