import { arrayMove } from "@dnd-kit/sortable";
import { Trash2 } from "lucide-react";
import { useState } from "react";
import type { KeyValue as RawKeyValue } from "@/bindings";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { bulkToRows, rowsToBulk } from "@/lib/bulk";
import type { Complete } from "@/lib/model";
import { CellInput, GridCell, GridRow, GridTable, VarCellInput } from "./GridTable";
import { useRowHighlight } from "./useRowHighlight";
import { useRowIds } from "./useRowIds";

type KeyValue = Complete<RawKeyValue>;

interface KeyValueTableProps {
  rows: KeyValue[];
  onChange: (rows: KeyValue[]) => void;
  namePlaceholder?: string;
  valuePlaceholder?: string;
  /** Names this table for "Go to" a variable, which flashes its row (see `useRowHighlight`). */
  highlightKey?: string;
}

/**
 * Editable `name | value` rows with an enabled checkbox, as a table. Typing into the empty last
 * row adds a new row. "Bulk edit" switches to a text area with one `name: value` per line.
 * "Descriptions" shows a column for what each row is for (shown when any row has one).
 */
export function KeyValueTable({
  rows,
  onChange,
  namePlaceholder = "Name",
  valuePlaceholder = "Value",
  highlightKey,
}: KeyValueTableProps) {
  // While bulk editing, the text is kept as typed (parsing on every key press would otherwise
  // reformat lines under the cursor). `null` means table mode.
  const [bulkText, setBulkText] = useState<string | null>(null);
  const [showDescriptions, setShowDescriptions] = useState(() =>
    rows.some((r) => (r.description ?? "") !== ""),
  );

  const update = (index: number, patch: Partial<KeyValue>) => {
    if (index === rows.length) {
      onChange([...rows, { name: "", value: "", enabled: true, ...patch }]);
    } else {
      onChange(rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
    }
  };
  const rowIds = useRowIds(rows.length);
  const remove = (index: number) => {
    rowIds.remove(index);
    onChange(rows.filter((_, i) => i !== index));
  };

  // One extra, empty row at the end for adding.
  const shown: KeyValue[] = [...rows, { name: "", value: "", enabled: true }];
  // Disabled rows don't define anything, so they are never the one to show.
  const highlightRef = useRowHighlight(
    highlightKey,
    rows.map((r) => (r.enabled ? r.name : "")),
  );

  return (
    <div ref={highlightRef} className="flex flex-col gap-1">
      <div className="flex justify-end gap-3">
        {bulkText === null && (
          <Button
            variant="link"
            size="sm"
            className="h-6 px-0 text-xs"
            aria-pressed={showDescriptions}
            onClick={() => setShowDescriptions(!showDescriptions)}
          >
            {showDescriptions ? "Hide descriptions" : "Descriptions"}
          </Button>
        )}
        <Button
          variant="link"
          size="sm"
          className="h-6 px-0 text-xs"
          onClick={() => setBulkText(bulkText === null ? rowsToBulk(rows) : null)}
        >
          {bulkText === null ? "Bulk edit" : "Table edit"}
        </Button>
      </div>

      {bulkText !== null ? (
        <Textarea
          className="min-h-40 font-mono text-xs"
          spellCheck={false}
          placeholder={"name: value\n//disabled: value"}
          value={bulkText}
          onChange={(e) => {
            setBulkText(e.target.value);
            // The text has no room for descriptions: keep them by name.
            onChange(
              bulkToRows(e.target.value).map((row) => ({
                ...row,
                description: rows.find((r) => r.name === row.name)?.description,
              })),
            );
          }}
        />
      ) : (
        <GridTable
          reorder={{
            ids: rowIds.ids,
            onMove: (from, to) => {
              rowIds.move(from, to);
              onChange(arrayMove(rows, from, to));
            },
          }}
          columns={[
            { label: "", width: "2.25rem" },
            { label: namePlaceholder, width: showDescriptions ? "28%" : "35%" },
            { label: valuePlaceholder },
            ...(showDescriptions ? [{ label: "Description", width: "30%" }] : []),
            { label: "", width: "2.25rem" },
          ]}
        >
          {shown.map((row, index) => {
            const isNew = index === rows.length;
            return (
              <GridRow
                key={isNew ? rowIds.addId : rowIds.ids[index]}
                muted={!row.enabled}
                sortIndex={isNew ? undefined : index}
              >
                <GridCell center>
                  <Checkbox
                    className="align-middle"
                    checked={row.enabled}
                    disabled={isNew}
                    onCheckedChange={(checked) => update(index, { enabled: checked === true })}
                    aria-label="Enabled"
                  />
                </GridCell>
                <GridCell>
                  <CellInput
                    placeholder={isNew ? `Add ${namePlaceholder.toLowerCase()}` : namePlaceholder}
                    // The description as a tooltip while its column is hidden.
                    title={showDescriptions ? undefined : row.description || undefined}
                    value={row.name}
                    onChange={(e) => update(index, { name: e.target.value })}
                  />
                </GridCell>
                <GridCell>
                  <VarCellInput
                    placeholder={valuePlaceholder}
                    value={row.value}
                    onChange={(value) => update(index, { value })}
                  />
                </GridCell>
                {showDescriptions && (
                  <GridCell>
                    <CellInput
                      className="font-sans"
                      placeholder="Description"
                      aria-label="Description"
                      value={row.description ?? ""}
                      onChange={(e) => update(index, { description: e.target.value })}
                    />
                  </GridCell>
                )}
                <GridCell center>
                  {!isNew && (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-7"
                      onClick={() => remove(index)}
                      aria-label="Remove row"
                    >
                      <Trash2 />
                    </Button>
                  )}
                </GridCell>
              </GridRow>
            );
          })}
        </GridTable>
      )}
    </div>
  );
}
