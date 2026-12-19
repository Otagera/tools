import { useEffect, useId, useState } from "react";
import { api } from "../lib/drop.ts";
import { tagColor } from "../lib/links.ts";

/** How a tag is stored, so "Machine Learning" matches "machine-learning". */
const norm = (t: string) =>
	t.toLowerCase().trim().replace(/^#/, "").replace(/\s+/g, "-");

let cache: { tag: string; count: number }[] | null = null;

/**
 * Comma-separated tags, with the tags already in use suggested underneath
 * while it has focus: most used first, narrowed by what's being typed.
 * Tap one (or press Tab) to take it.
 */
export function TagInput({
	value,
	onChange,
	className,
	placeholder = "Tags, comma separated",
	onEnter,
}: {
	value: string;
	onChange: (v: string) => void;
	className?: string;
	placeholder?: string;
	onEnter?: () => void;
}) {
	const [all, setAll] = useState(cache ?? []);
	const [focused, setFocused] = useState(false);
	const listId = useId();

	useEffect(() => {
		api<{ tag: string; count: number }[]>("/api/links/tags")
			.then((r) => {
				cache = r;
				setAll(r);
			})
			.catch(() => {});
	}, []);

	const parts = value.split(",");
	const current = norm(parts[parts.length - 1] ?? "");
	const used = new Set(parts.slice(0, -1).map(norm).filter(Boolean));

	const free = all.filter((t) => !used.has(t.tag) && t.tag !== current);
	const suggestions = current
		? [
				...free.filter((t) => t.tag.startsWith(current)),
				...free.filter(
					(t) => !t.tag.startsWith(current) && t.tag.includes(current),
				),
			].slice(0, 10)
		: free.slice(0, 10);

	function take(tag: string) {
		const kept = parts
			.slice(0, -1)
			.map((p) => p.trim())
			.filter(Boolean);
		onChange(`${[...kept, tag].join(", ")}, `);
	}

	return (
		<div className="flex flex-col gap-1.5">
			<input
				className={className}
				aria-label="Tags"
				aria-describedby={suggestions.length && focused ? listId : undefined}
				placeholder={placeholder}
				autoComplete="off"
				value={value}
				onChange={(e) => onChange(e.target.value)}
				onFocus={() => setFocused(true)}
				onBlur={() => setFocused(false)}
				onKeyDown={(e) => {
					if (e.key === "Tab" && !e.shiftKey && current && suggestions[0]) {
						e.preventDefault();
						take(suggestions[0].tag);
					} else if (e.key === "Enter" && onEnter) onEnter();
				}}
			/>
			{focused && suggestions.length > 0 && (
				<div id={listId} className="flex flex-wrap gap-1.5">
					{suggestions.map((t) => (
						<button
							key={t.tag}
							type="button"
							className="chip"
							// Keep focus in the field, so the list stays and typing goes on.
							onMouseDown={(e) => e.preventDefault()}
							onClick={() => take(t.tag)}
						>
							<span className="dot" style={{ background: tagColor(t.tag) }} />
							{t.tag}
							<span className="faint tnum">{t.count}</span>
						</button>
					))}
				</div>
			)}
		</div>
	);
}
