/** The bytes of a file the User gave, as they go to the main process. */
export function readFileAsBase64(file: File): Promise<string> {
  if (file.size === 0) {
    return Promise.resolve("");
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Unable to read file."));
    reader.onload = () => {
      if (typeof reader.result !== "string") {
        reject(new Error("Unable to read file."));
        return;
      }
      const comma = reader.result.indexOf(",");
      resolve(comma >= 0 ? reader.result.slice(comma + 1) : "");
    };
    reader.readAsDataURL(file);
  });
}
