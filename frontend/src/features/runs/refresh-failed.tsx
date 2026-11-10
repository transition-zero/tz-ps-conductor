import { WarningIcon } from "@phosphor-icons/react";
import type { ReactNode } from "react";
import { Alert, AlertTitle } from "#/ui/components/alert";

export function RefreshFailed({
	reads,
	children,
}: {
	reads: readonly { isRefetchError: boolean }[];
	children: ReactNode;
}) {
	if (!reads.some((read) => read.isRefetchError)) {
		return null;
	}
	return (
		<Alert>
			<WarningIcon />
			<AlertTitle>{children}</AlertTitle>
		</Alert>
	);
}
