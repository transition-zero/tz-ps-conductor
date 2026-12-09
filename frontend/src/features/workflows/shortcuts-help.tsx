import { useLingui } from "@lingui/react/macro";
import { Button } from "@/ui/button";
import { KeyboardIcon } from "@/ui/icons";
import { Kbd } from "@/ui/kbd";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";

/** The editor's keys, in a small popover from the bar. */
export function ShortcutsHelp() {
	const { t } = useLingui();
	const rows: [string, string][] = [
		["↑ ↓", t`Move between steps, into and out of loops`],
		["← →", t`Fold or unfold the selected loop or If`],
		[t`Enter`, t`Add a step after the selected one`],
		[t`Tab`, t`Move through a step's values`],
		[t`Esc`, t`Back to the step from one of its values`],
		["⌫", t`Delete the step`],
		["⌥ ↑ ↓", t`Move the step up or down`],
		["⌘ D", t`Duplicate the step`],
		["⌘ C  ⌘ X  ⌘ V", t`Copy, cut, and paste after the selected step`],
		["⌘ Z  ⇧⌘ Z", t`Undo and redo`],
		["⌘ S", t`Save`],
		["⌘ ↵", t`Save and run`],
		["⇧ ↵", t`Run to the selected step`],
		["⌥ ↵", t`Open an expression in the larger editor`],
		[t`Ctrl Space`, t`Complete an expression`],
	];
	return (
		<Popover>
			<PopoverTrigger
				render={<Button variant="ghost" size="icon-sm" />}
				aria-label={t`Keyboard shortcuts`}
			>
				<KeyboardIcon />
			</PopoverTrigger>
			<PopoverContent align="end" className="w-96 gap-1 p-3">
				<b className="pb-1 text-sm">{t`Keyboard`}</b>
				{rows.map(([keys, does]) => (
					<div key={does} className="flex items-center gap-3 text-xs">
						<Kbd className="min-w-16 justify-center">{keys}</Kbd>
						<span className="text-foreground-secondary">{does}</span>
					</div>
				))}
			</PopoverContent>
		</Popover>
	);
}
