/** As a download: iOS opens a contact card as a contact, Android imports it. */
export const saveFile = (file: File): void => {
  const url = URL.createObjectURL(file);
  Object.assign(document.createElement("a"), { href: url, download: file.name }).click();
  // The download reads it after the click.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
};
