'use client';

import * as React from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Loader2 } from 'lucide-react';

import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

/**
 * A column definition for SimpleDataTable. `render` receives the row and
 * returns the cell content; `header` and `className` apply to the column as a
 * whole.
 */
export interface SimpleColumn<T> {
  key: string;
  header: React.ReactNode;
  className?: string;
  render: (row: T) => React.ReactNode;
}

interface SimpleDataTableProps<T> {
  columns: Array<SimpleColumn<T>>;
  rows: T[];
  rowKey: (row: T) => string;
  isLoading?: boolean;
  emptyTitle?: string;
  emptyDescription?: string;
  emptyIcon?: React.ComponentType<{ className?: string }>;
  /**
   * Rows beyond this count are windowed with @tanstack/react-virtual inside a
   * scroll container, so unbounded lists never mount thousands of rows at
   * once. Set to `0` to always virtualize, `Infinity` to never.
   */
  virtualizeThreshold?: number;
  /** Scroll-container height when virtualizing. */
  maxHeight?: number;
  /** Estimated row height for the virtualizer (px). */
  rowHeight?: number;
}

/**
 * Shared table for secondary/detail views: consistent loading and empty
 * states, sticky header, and automatic virtualization for long lists — so
 * dialogs and profile tabs don't hand-roll the same `<Table>` markup (or
 * render every row of an unbounded dataset) anymore.
 */
export function SimpleDataTable<T>({
  columns,
  rows,
  rowKey,
  isLoading = false,
  emptyTitle = 'No data',
  emptyDescription,
  emptyIcon: EmptyIcon,
  virtualizeThreshold = 60,
  maxHeight = 400,
  rowHeight = 44,
}: SimpleDataTableProps<T>) {
  const colCount = columns.length;
  const shouldVirtualize = rows.length > virtualizeThreshold;

  const scrollRef = React.useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => (shouldVirtualize ? scrollRef.current : null),
    estimateSize: () => rowHeight,
    overscan: 8,
  });

  if (isLoading) {
    return (
      <div className="flex h-40 items-center justify-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading...
      </div>
    );
  }

  if (rows.length === 0) {
    return (
      <div className="flex h-40 flex-col items-center justify-center gap-1 text-center">
        {EmptyIcon ? <EmptyIcon className="h-8 w-8 text-muted-foreground/40 mb-1" /> : null}
        <p className="text-sm font-medium text-foreground/80">{emptyTitle}</p>
        {emptyDescription ? (
          <p className="text-xs text-muted-foreground">{emptyDescription}</p>
        ) : null}
      </div>
    );
  }

  const header = (
    <TableHeader className="sticky top-0 z-10 bg-card">
      <TableRow className="hover:bg-transparent">
        {columns.map((col) => (
          <TableHead key={col.key} className={col.className}>
            {col.header}
          </TableHead>
        ))}
      </TableRow>
    </TableHeader>
  );

  if (!shouldVirtualize) {
    return (
      <div className="overflow-x-auto">
        <Table>
          {header}
          <TableBody>
            {rows.map((row) => (
              <TableRow key={rowKey(row)}>
                {columns.map((col) => (
                  <TableCell key={col.key} className={col.className}>
                    {col.render(row)}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    );
  }

  const virtualRows = virtualizer.getVirtualItems();
  const paddingTop = virtualRows.length > 0 ? virtualRows[0].start : 0;
  const paddingBottom =
    virtualRows.length > 0
      ? virtualizer.getTotalSize() - virtualRows[virtualRows.length - 1].end
      : 0;

  return (
    <div
      ref={scrollRef}
      className="overflow-auto"
      style={{ maxHeight }}
    >
      <Table>
        {header}
        <TableBody>
          {paddingTop > 0 && (
            <TableRow aria-hidden className="hover:bg-transparent pointer-events-none">
              <TableCell colSpan={colCount} style={{ height: paddingTop, padding: 0, border: 0 }} />
            </TableRow>
          )}
          {virtualRows.map((virtualRow) => {
            const row = rows[virtualRow.index];
            return (
              <TableRow key={rowKey(row)}>
                {columns.map((col) => (
                  <TableCell key={col.key} className={col.className}>
                    {col.render(row)}
                  </TableCell>
                ))}
              </TableRow>
            );
          })}
          {paddingBottom > 0 && (
            <TableRow aria-hidden className="hover:bg-transparent pointer-events-none">
              <TableCell colSpan={colCount} style={{ height: paddingBottom, padding: 0, border: 0 }} />
            </TableRow>
          )}
        </TableBody>
      </Table>
    </div>
  );
}
