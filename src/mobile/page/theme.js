// Light or dark as the phone is, before the first picture. A file of its own:
// the site's policy runs no script written into the page, and a module comes
// after the first picture.
const dark = matchMedia("(prefers-color-scheme: dark)");
const follow = () => document.documentElement.classList.toggle("dark", dark.matches);
follow();
dark.addEventListener("change", follow);
