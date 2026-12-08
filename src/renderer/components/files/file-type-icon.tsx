import {
  FileCodeIcon,
  FileCssIcon,
  FileCsvIcon,
  FileHtmlIcon,
  FileIcon,
  FileImageIcon,
  FileJsIcon,
  FileJsxIcon,
  FileMdIcon,
  FilePdfIcon,
  FilePyIcon,
  FileTextIcon,
  FileTsIcon,
  FileTsxIcon,
  FileZipIcon,
  type Icon
} from "@phosphor-icons/react";

const BY_EXTENSION: Record<string, Icon> = {
  ts: FileTsIcon, mts: FileTsIcon, cts: FileTsIcon, tsx: FileTsxIcon,
  js: FileJsIcon, mjs: FileJsIcon, cjs: FileJsIcon, jsx: FileJsxIcon,
  md: FileMdIcon, markdown: FileMdIcon, mdx: FileMdIcon,
  css: FileCssIcon, scss: FileCssIcon, less: FileCssIcon,
  html: FileHtmlIcon, htm: FileHtmlIcon,
  py: FilePyIcon,
  png: FileImageIcon, jpg: FileImageIcon, jpeg: FileImageIcon, gif: FileImageIcon, webp: FileImageIcon,
  svg: FileImageIcon, ico: FileImageIcon, bmp: FileImageIcon, avif: FileImageIcon, icns: FileImageIcon,
  pdf: FilePdfIcon,
  zip: FileZipIcon, gz: FileZipIcon, tgz: FileZipIcon, dmg: FileZipIcon,
  csv: FileCsvIcon, tsv: FileCsvIcon,
  txt: FileTextIcon, rst: FileTextIcon, adoc: FileTextIcon, log: FileTextIcon
};

const CODE_EXTENSIONS = new Set([
  "json", "jsonc", "yml", "yaml", "toml", "xml", "plist", "sh", "zsh", "bash", "rb", "go", "rs", "java", "kt",
  "swift", "c", "h", "cpp", "hpp", "cs", "php", "sql", "vue", "svelte", "astro", "lua", "mk", "gradle", "ini", "env"
]);

function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

/** A file's icon by its kind, monochrome: color is kept for status. One map for the changes card and the project tree. */
export const FileTypeIcon = (props: { name: string; size?: number; className?: string }): JSX.Element => {
  const extension = extensionOf(props.name);
  const Glyph = BY_EXTENSION[extension] ?? (CODE_EXTENSIONS.has(extension) ? FileCodeIcon : extension ? FileIcon : FileTextIcon);
  return <Glyph size={props.size ?? 14} className={props.className} aria-hidden />;
};
