import { useLingui } from "@lingui/react/macro";

export function ShellNotFound() {
	const { t } = useLingui();
	return (
		<section className="flex flex-col gap-2 p-6">
			<h1 className="font-heading text-2xl font-semibold">{t`Not found`}</h1>
			<p className="text-foreground-secondary">
				{t`There is no page at this address.`}
			</p>
		</section>
	);
}
