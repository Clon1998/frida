/** The file types the OpenAPI importer reads (also the file dialog's filter). */
export const OPENAPI_EXTENSIONS = ["yaml", "yml", "json"];

/** What a dropped file or folder can be imported as. */
export type DropKind = "openapi" | "bruno" | "archive";

/**
 * What `path` can be imported as, judged by its name: `.zip` is a Frida archive, `.yaml`,
 * `.yml` and `.json` an OpenAPI spec, and a name without an extension a (Bruno collection)
 * folder. `null`: none of these. The UI can't look at the file system, so the import's preview
 * is what really checks it.
 */
export function dropKindOf(path: string): DropKind | null {
  const name = path.split(/[\\/]/).filter(Boolean).pop() ?? "";
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return "bruno";
  const extension = name.slice(dot + 1).toLowerCase();
  if (extension === "zip") return "archive";
  return OPENAPI_EXTENSIONS.includes(extension) ? "openapi" : null;
}
