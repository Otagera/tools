import { useState } from "react";
import type { Link } from "../lib/links.ts";
import { KindIcon } from "./icons.tsx";

/** A link's square picture, or its kind's icon on a tint when there's none. */
export function Cover({ link }: { link: Link }) {
	const [ok, setOk] = useState(true);
	const kind = link.kind ?? "site";
	if (link.image && ok)
		return (
			<img
				src={link.image}
				alt=""
				loading="lazy"
				onError={() => setOk(false)}
				className="aspect-square w-full rounded-xl object-cover"
				style={{
					boxShadow: "0 0 0 .5px rgba(0,0,0,.12), var(--shadow)",
					background: "var(--field)",
				}}
			/>
		);
	return (
		<span
			aria-hidden="true"
			className="grid aspect-square w-full place-items-center rounded-xl"
			style={{
				background: `color-mix(in srgb, var(--k-${kind}) 14%, var(--card))`,
				boxShadow: "0 0 0 1px var(--hairline)",
			}}
		>
			<KindIcon kind={kind} size={40} />
		</span>
	);
}
