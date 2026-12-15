import {
	type LinkOptions,
	useNavigate,
	useRouter,
} from "@tanstack/react-router";

export const NETWORK_OVERVIEW = "/projects/$project/networks/$name" as const;

function sameSegment(a: string, b: string) {
	try {
		return decodeURIComponent(a) === decodeURIComponent(b);
	} catch {
		return a === b;
	}
}

export function useFollowRename() {
	const router = useRouter();
	const navigate = useNavigate();

	return async (
		from: LinkOptions,
		to: LinkOptions,
		onFollow?: () => void,
		ignoreBlocker = false,
	) => {
		const old = router.buildLocation(from).pathname.split("/");
		const { pathname, searchStr, hash } = router.state.location;
		const here = pathname.split("/");
		if (
			old.some(
				(segment, i) => here[i] === undefined || !sameSegment(here[i], segment),
			)
		)
			return;
		onFollow?.();
		const { publicHref } = router.buildLocation(to);
		const rest = here.slice(old.length).map((segment) => `/${segment}`);
		await navigate({
			href: `${publicHref}${rest.join("")}${searchStr}${hash && `#${hash}`}`,
			replace: true,
			ignoreBlocker,
		});
	};
}
