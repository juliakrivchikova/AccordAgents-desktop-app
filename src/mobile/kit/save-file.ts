/** As a download: iOS opens a contact card as a contact, Android imports it. */
export const saveFile = (file: File): void => {
  const url = URL.createObjectURL(file);
  const link = Object.assign(document.createElement("a"), { href: url, download: file.name });
  // Safari may leave a click on one that stands nowhere.
  document.body.append(link);
  link.click();
  link.remove();
  // The download reads it after the click.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
};
