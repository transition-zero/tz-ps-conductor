import { Button } from "@transitionzero/ui/components/button";
import { FileUpIcon } from "@transitionzero/ui/icons";
import { cn } from "cn";
import { type DragEvent, useId, useRef, useState } from "react";

function FileDropZone({
	className,
	id,
	label,
	description,
	chooseLabel = "Choose file",
	accept,
	multiple = false,
	disabled = false,
	onFiles,
	"aria-invalid": ariaInvalid,
	...props
}: Omit<React.ComponentProps<"div">, "onDrop"> & {
	label: React.ReactNode;
	description?: React.ReactNode;
	chooseLabel?: React.ReactNode;
	accept?: string;
	multiple?: boolean;
	disabled?: boolean;
	onFiles: (files: File[]) => void;
}) {
	const input = useRef<HTMLInputElement>(null);
	const [over, setOver] = useState(false);
	const labelId = useId();
	const descriptionId = useId();

	const onDragOver = (event: DragEvent) => {
		if (disabled) return;
		event.preventDefault();
		setOver(true);
	};
	const onDragLeave = (event: DragEvent) => {
		if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
			setOver(false);
		}
	};
	const onDrop = (event: DragEvent) => {
		event.preventDefault();
		setOver(false);
		if (!disabled) onFiles(Array.from(event.dataTransfer.files));
	};

	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: the Choose button is the keyboard path.
		<div
			data-slot="file-drop-zone"
			// Tells axe the text belongs to an inactive control, which contrast exempts.
			aria-disabled={disabled || undefined}
			data-over={over || undefined}
			data-disabled={disabled || undefined}
			className={cn(
				"flex items-center gap-4 rounded-panel border border-dashed border-input bg-muted p-4 text-sm transition-colors aria-invalid:border-destructive data-disabled:opacity-60 data-over:border-solid data-over:border-ring data-over:bg-brand-soft",
				className,
			)}
			aria-invalid={ariaInvalid}
			onDragEnter={onDragOver}
			onDragOver={onDragOver}
			onDragLeave={onDragLeave}
			onDrop={onDrop}
			{...props}
		>
			<span className="flex size-9 shrink-0 items-center justify-center rounded-lg border bg-card text-foreground [&>svg]:size-4">
				<FileUpIcon aria-hidden="true" />
			</span>
			<span className="flex min-w-0 flex-1 flex-col gap-0.5">
				<span id={labelId} className="text-muted-foreground">
					{label}
				</span>
				{description && <span id={descriptionId}>{description}</span>}
			</span>
			<Button
				id={id}
				type="button"
				variant="outline"
				size="sm"
				disabled={disabled}
				aria-invalid={ariaInvalid}
				aria-describedby={description ? `${labelId} ${descriptionId}` : labelId}
				onClick={() => input.current?.click()}
			>
				{chooseLabel}
			</Button>
			<input
				ref={input}
				type="file"
				accept={accept}
				multiple={multiple}
				disabled={disabled}
				tabIndex={-1}
				aria-hidden="true"
				className="sr-only"
				onChange={(event) => {
					onFiles(Array.from(event.target.files ?? []));
					event.target.value = "";
				}}
			/>
		</div>
	);
}

export { FileDropZone };
