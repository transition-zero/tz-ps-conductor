import {
	type LinkOptions,
	useNavigate,
	useRouter,
} from "@tanstack/react-router";

export function useFollowRename() {
	const router = useRouter();
	const navigate = useNavigate();

	return async (from: LinkOptions, to: LinkOptions, onFollow?: () => void) => {
		const old = router.buildLocation(from).pathname.split("/");
		const { pathname, searchStr, hash } = router.state.location;
		const here = pathname.split("/");
		if (
			old.some(
				(segment, i) =>
					here[i] === undefined ||
					decodeURIComponent(here[i]) !== decodeURIComponent(segment),
			)
		)
			return;
		onFollow?.();
		const { publicHref } = router.buildLocation(to);
		const rest = here.slice(old.length).map((segment) => `/${segment}`);
		await navigate({
			href: `${publicHref}${rest.join("")}${searchStr}${hash && `#${hash}`}`,
			replace: true,
		});
	};
}
