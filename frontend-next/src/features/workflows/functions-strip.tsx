import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { CHIP, EDIT_ONLY } from "@/features/workflows/constants";
import { readFunctions } from "@/features/workflows/form";
import { countUses, removeFunction } from "@/features/workflows/functions";
import { useEditor } from "@/features/workflows/use-editor";
import { cn } from "@/lib/utils";
import { FunctionSquareIcon, XIcon } from "@/ui/icons";

/** The workflow's functions under its inputs, each with its uses; one unused can go. */
export function FunctionsStrip() {
	const { t } = useLingui();
	const { form, edit } = useEditor();
	const functions = readFunctions(form);
	if (functions.length === 0) return null;
	return (
		<div className="mt-1.5 inline-flex max-w-4xl flex-wrap items-center gap-x-2 gap-y-1.5 rounded-xl border border-border-strong bg-card px-2.5 py-1.5 shadow-xs">
			<span className="text-xs text-foreground-faint">{t`Functions`}</span>
			{functions.map((held) => {
				const uses = countUses(form, held.id);
				return (
					<span
						key={held.id}
						className={cn(CHIP, "gap-1 border border-border bg-transparent")}
					>
						<FunctionSquareIcon className="size-3 text-brand" />
						<span className="font-medium">{held.name}</span>
						<span className="text-foreground-faint">
							{uses === 0
								? t`unused`
								: plural(uses, { one: "# use", other: "# uses" })}
						</span>
						{uses === 0 && (
							<button
								type="button"
								aria-label={t`Delete the function ${held.name}`}
								onClick={() =>
									edit((current) => removeFunction(current, held.id))
								}
								className={cn(
									"grid size-4 place-items-center rounded-sm text-foreground-faint hover:text-destructive",
									EDIT_ONLY,
								)}
							>
								<XIcon className="size-3" />
							</button>
						)}
					</span>
				);
			})}
		</div>
	);
}
