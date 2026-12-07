/**
 * The home page's links to the other apps. Edit freely: this is just a list.
 */

export interface AppLink {
	name: string;
	url: string;
	what: string;
}

export const APPS: AppLink[] = [
	{ name: "Kudi", url: "https://kudi.otagera.xyz", what: "Money" },
	{ name: "Couch", url: "https://couch.otagera.xyz", what: "What to watch" },
	{ name: "Comics", url: "https://comics.otagera.xyz", what: "Catalogue" },
	{ name: "Komga", url: "https://komga.otagera.xyz", what: "Read comics" },
	{ name: "Events", url: "https://events.otagera.xyz", what: "Pages" },
	{ name: "Chatterbox", url: "https://chatterbox.otagera.xyz", what: "Logs" },
	{ name: "Coolify", url: "https://admin.otagera.xyz", what: "Deploys" },
];
