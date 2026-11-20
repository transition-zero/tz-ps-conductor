import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useDiscardDraft } from "@/features/drafts/use-discard-draft";
import { useReapplyDraft } from "@/features/drafts/use-reapply-draft";
import { useStaleDraft } from "@/features/drafts/use-stale-draft";
import { useVersionNumber } from "@/features/drafts/use-version-number";
import { changeCount } from "@/features/drafts/utils";
import { useReadOnlyVersion } from "@/features/shell/use-read-only-version";
import { Button } from "@/ui/button";

export function StaleDraftBand({
	project,
	name,
}: {
	project: string;
	name: string;
}) {
	const { t, i18n } = useLingui();
	const stale = useStaleDraft(project, name);
	const base = useVersionNumber(project, name, stale?.record.baseVersion);
	const target = useVersionNumber(project, name, stale?.target);
	const readOnly = useReadOnlyVersion();
	if (stale === undefined || target === undefined || readOnly !== null)
		return null;
	const count = changeCount(stale.record);
	const now = i18n.number(target);
	const was = base === undefined ? undefined : i18n.number(base);
	return (
		<section
			aria-label={t`Stale draft`}
			className="flex h-10 shrink-0 items-center gap-3 border-b border-border/55 bg-destructive/6 px-6 text-sm"
		>
			<span
				aria-hidden
				className="h-3.5 w-0.75 shrink-0 rounded-full bg-destructive"
			/>
			<span className="shrink-0 font-semibold text-foreground">{t`Stale draft.`}</span>
			<span className="min-w-0 truncate text-foreground-secondary">
				{t`${name} changed to v${now} while you were editing.`}{" "}
				{was === undefined
					? plural(count, {
							one: "Your # change sits on an earlier version.",
							other: "Your # changes sit on an earlier version.",
						})
					: plural(count, {
							one: `Your # change sits on v${was}.`,
							other: `Your # changes sit on v${was}.`,
						})}
			</span>
			<div className="ms-auto flex shrink-0 items-center gap-1.5">
				<Button
					variant="ghost"
					size="sm"
					onClick={() => useDiscardDraft.getState().open({ project, name })}
				>
					{t`Discard`}
				</Button>
				<Button
					size="sm"
					onClick={() => useReapplyDraft.getState().open({ project, name })}
				>
					{t`Re-apply on v${now}…`}
				</Button>
			</div>
		</section>
	);
}
