import { useLingui } from "@lingui/react/macro";
import { getRouteApi } from "@tanstack/react-router";
import { type ReactNode, useId } from "react";
import { Button } from "@/ui/button";

const routeApi = getRouteApi("/_shell/projects/$project/workflows/$workflow");

/** The strip over a read-only view of the editor, whose first action returns to editing. */
export function WorkflowReadOnlyBanner({
	heading,
	detail,
	children,
}: {
	heading: ReactNode;
	detail?: ReactNode;
	children?: ReactNode;
}) {
	const { t } = useLingui();
	const navigate = routeApi.useNavigate();
	const headingId = useId();
	return (
		<div
			role="status"
			aria-labelledby={headingId}
			className="flex shrink-0 items-center gap-3 border-b border-brand-line bg-brand-soft px-3.5 py-2 text-sm"
		>
			<span id={headingId} className="font-medium">
				{heading}
			</span>
			{detail !== undefined && (
				<span className="min-w-0 truncate text-foreground-secondary">
					{detail}
				</span>
			)}
			<span className="grow" />
			<Button
				size="sm"
				variant="outline"
				onClick={() =>
					void navigate({
						search: (prev) => ({ ...prev, version: undefined, run: undefined }),
					})
				}
			>
				{t`Back to editing`}
			</Button>
			{children}
		</div>
	);
}
