import { useLingui } from "@lingui/react/macro";
import { TakeOverButton } from "@/features/drafts/take-over-button";
import { useDiscardDraft } from "@/features/drafts/use-discard-draft";
import { useDraftAccess } from "@/features/drafts/use-draft-access";
import { useReapplyDraft } from "@/features/drafts/use-reapply-draft";
import { useStaleDraft } from "@/features/drafts/use-stale-draft";
import { useStaleWords } from "@/features/drafts/use-stale-words";
import { useVersionNumber } from "@/features/drafts/use-version-number";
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
	const reads = useDraftAccess() === "reader";
	const target = useVersionNumber(project, name, stale?.target);
	const { moved, behind } = useStaleWords(
		project,
		name,
		stale?.record,
		stale?.target,
	);
	if (stale === undefined) return null;
	const now = target === undefined ? undefined : i18n.number(target);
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
				{moved
					? `${now === undefined ? t`${name} changed to a newer version while you were editing.` : t`${name} changed to v${now} while you were editing.`} ${behind}`
					: behind}
			</span>
			<div className="ms-auto flex shrink-0 items-center gap-1.5">
				{reads ? (
					<TakeOverButton project={project} name={name} size="sm" />
				) : (
					<>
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
							{now === undefined
								? t`Re-apply on the new version…`
								: t`Re-apply on v${now}…`}
						</Button>
					</>
				)}
			</div>
		</section>
	);
}
