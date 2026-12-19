/**
 * The home page's links to the other apps. Edit freely: this is just a list.
 */

import type { AppGlyph } from "../components/icons.tsx";

export interface AppLink {
	name: string;
	url: string;
	what: string;
	/** Its icon on the home page: a glyph on this colour. */
	color: string;
	glyph: AppGlyph;
}

export const APPS: AppLink[] = [
	{
		name: "Kudi",
		url: "https://kudi.otagera.xyz",
		what: "Money",
		color: "#1f8a5b",
		glyph: "money",
	},
	{
		name: "Couch",
		url: "https://couch.otagera.xyz",
		what: "What to watch",
		color: "#7a5bd1",
		glyph: "tv",
	},
	{
		name: "Comics",
		url: "https://comics.otagera.xyz",
		what: "Catalogue",
		color: "#e5534b",
		glyph: "comic",
	},
	{
		name: "Komga",
		url: "https://komga.otagera.xyz",
		what: "Read comics",
		color: "#1a9aa0",
		glyph: "book",
	},
	{
		name: "Events",
		url: "https://events.otagera.xyz",
		what: "Pages",
		color: "#e88a2e",
		glyph: "calendar",
	},
	{
		name: "Chatterbox",
		url: "https://chatterbox.otagera.xyz",
		what: "Logs",
		color: "#4a5568",
		glyph: "logs",
	},
	{
		name: "Coolify",
		url: "https://admin.otagera.xyz",
		what: "Deploys",
		color: "#4553c9",
		glyph: "deploy",
	},
	{
		name: "Paratransit",
		url: "https://paratransit.otagera.xyz",
		what: "Paratransit",
		color: "#1f8a5b",
		glyph: "car",
	},
];
