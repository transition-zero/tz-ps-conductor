import type { NewerRelease } from "@tz-ps-conductor/sdk/generated/model/newerRelease";

const REPOSITORY = "transition-zero/tz-ps-composer";

export function upgradeCommand({ tag, version }: NewerRelease): string {
	return [
		`gh release download ${tag} --repo ${REPOSITORY} --pattern '*.whl'`,
		`uv tool install ./tz_ps_conductor-${version}-py3-none-any.whl`,
	].join("\n");
}
