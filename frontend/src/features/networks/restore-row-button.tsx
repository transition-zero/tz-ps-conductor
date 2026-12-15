import { useLingui } from "@lingui/react/macro";
import type { NetworkVersion } from "@tz-ps-conductor/sdk/generated/model";
import {
	type RestoreOrigin,
	useRestoreVersion,
} from "@/features/networks/use-restore-version";
import { Button } from "@/ui/button";
import { RotateCcwIcon } from "@/ui/icons";

export function RestoreRowButton({
	project,
	name,
	version,
	origin,
}: {
	project: string;
	name: string;
	version: NetworkVersion;
	origin: RestoreOrigin;
}) {
	const { t, i18n } = useLingui();
	return (
		<Button
			variant="outline"
			size="xs"
			aria-label={t`Restore v${i18n.number(version.version_number)}, ${version.title}`}
			onClick={() =>
				useRestoreVersion
					.getState()
					.open({ project, name, version: version.version_id, origin })
			}
		>
			<RotateCcwIcon />
			{t`Restore`}
		</Button>
	);
}
