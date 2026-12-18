import { Eye, Pencil } from "lucide-react";
import { type ReactNode, useState } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { commands } from "@/bindings";
import { CodeEditor } from "@/components/editor/CodeEditor";
import { Button } from "@/components/ui/button";
import { showError, unwrap } from "@/lib/api";
import { cn } from "cn";
import { SectionNote } from "./sections";

/**
 * The Docs sub-tab of the collection, folder and request editors: Markdown with an editor and a
 * preview. Opens in the preview when there is something to read, in the editor otherwise.
 */
export function DocsSection({
  value,
  onChange,
  note,
}: {
  value: string;
  onChange: (value: string) => void;
  /** Where the docs are saved, e.g. "Saved as README.md next to collection.yaml". */
  note?: ReactNode;
}) {
  const [editing, setEditing] = useState(() => value.trim() === "");
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-start justify-between gap-2">
        {note ? <SectionNote>{note}</SectionNote> : <span />}
        <div className="mb-2 flex gap-1" role="group" aria-label="Docs view">
          <Button
            size="sm"
            variant={editing ? "secondary" : "ghost"}
            className={cn("h-7", !editing && "text-muted-foreground")}
            aria-pressed={editing}
            onClick={() => setEditing(true)}
          >
            <Pencil /> Edit
          </Button>
          <Button
            size="sm"
            variant={editing ? "ghost" : "secondary"}
            className={cn("h-7", editing && "text-muted-foreground")}
            aria-pressed={!editing}
            onClick={() => setEditing(false)}
          >
            <Eye /> Preview
          </Button>
        </div>
      </div>
      {editing ? (
        <CodeEditor
          className="min-h-24 flex-1 overflow-hidden rounded-md border"
          value={value}
          language="text"
          onChange={onChange}
        />
      ) : (
        <div className="min-h-24 flex-1 overflow-auto rounded-md border px-4 py-3">
          {value.trim() === "" ? (
            <p className="text-sm text-muted-foreground">
              No docs yet. Click Edit to write some (Markdown).
            </p>
          ) : (
            <MarkdownPreview source={value} />
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Markdown rendered as React elements. Raw HTML in the source is not rendered (react-markdown
 * leaves it out by default), so a README can't run scripts or load content into the app.
 * Links open in the system browser; images show as links, since a README's relative image
 * paths don't resolve inside the app.
 */
export function MarkdownPreview({ source }: { source: string }) {
  return (
    <div className="text-sm leading-relaxed" data-testid="markdown-preview">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={COMPONENTS}>
        {source}
      </ReactMarkdown>
    </div>
  );
}

const openLink = (href: string | undefined) => {
  if (href) void unwrap(commands.openLink(href)).catch(showError);
};

const COMPONENTS: Components = {
  h1: ({ children }) => (
    <h1 className="mt-4 mb-2 border-b pb-1 text-xl font-semibold first:mt-0">{children}</h1>
  ),
  h2: ({ children }) => (
    <h2 className="mt-4 mb-2 border-b pb-1 text-lg font-semibold first:mt-0">{children}</h2>
  ),
  h3: ({ children }) => <h3 className="mt-3 mb-1.5 font-semibold first:mt-0">{children}</h3>,
  h4: ({ children }) => <h4 className="mt-3 mb-1 font-medium first:mt-0">{children}</h4>,
  p: ({ children }) => <p className="my-2 first:mt-0 last:mb-0">{children}</p>,
  ul: ({ children, className }) => (
    <ul
      className={cn(
        "my-2 pl-5",
        className?.includes("contains-task-list") ? "list-none pl-1" : "list-disc",
      )}
    >
      {children}
    </ul>
  ),
  ol: ({ children }) => <ol className="my-2 list-decimal pl-5">{children}</ol>,
  li: ({ children }) => <li className="my-0.5">{children}</li>,
  blockquote: ({ children }) => (
    <blockquote className="my-2 border-l-2 pl-3 text-muted-foreground">{children}</blockquote>
  ),
  hr: () => <hr className="my-4" />,
  a: ({ children, href }) => (
    <a
      href={href}
      className="text-primary underline underline-offset-2"
      onClick={(e) => {
        // Never navigate the app's own window.
        e.preventDefault();
        openLink(href);
      }}
    >
      {children}
    </a>
  ),
  img: ({ alt, src }) => (
    <a
      href={typeof src === "string" ? src : undefined}
      className="text-primary underline underline-offset-2"
      onClick={(e) => {
        e.preventDefault();
        openLink(typeof src === "string" ? src : undefined);
      }}
    >
      [image: {alt || src}]
    </a>
  ),
  // Inline code; fenced blocks are wrapped in `pre` below, which restyles them.
  code: ({ children, className }) => (
    <code className={cn("rounded bg-muted px-1 py-0.5 font-mono text-xs", className)}>
      {children}
    </code>
  ),
  pre: ({ children }) => (
    <pre className="my-2 overflow-x-auto rounded-md border bg-muted/40 p-3 font-mono text-xs [&_code]:bg-transparent [&_code]:p-0">
      {children}
    </pre>
  ),
  table: ({ children }) => (
    <div className="my-2 overflow-x-auto">
      <table className="border-collapse text-xs">{children}</table>
    </div>
  ),
  th: ({ children }) => (
    <th className="border bg-muted/40 px-2 py-1 text-left font-medium">{children}</th>
  ),
  td: ({ children }) => <td className="border px-2 py-1">{children}</td>,
  input: ({ checked, type }) =>
    type === "checkbox" ? (
      <input type="checkbox" checked={checked} disabled className="mr-1.5 align-middle" />
    ) : null,
};
