export interface PaginatedPage<T> {
  data?: {
    data?: T[];
    totalPages?: number;
  };
}

/**
 * Load every page from a paginated list endpoint for a complete export.
 * Requires stable pagination metadata and fails closed if the page count
 * changes during traversal, rather than silently returning a partial report.
 */
export async function fetchAllPages<T>(
  loadPage: (page: number) => Promise<PaginatedPage<T>>
): Promise<T[]> {
  const first = await loadPage(1);
  const totalPages = first.data?.totalPages;
  if (typeof totalPages !== "number" || !Number.isInteger(totalPages) || totalPages < 0) {
    throw new Error("Pagination metadata is missing; refusing to export an incomplete report");
  }

  const items = [...(first.data?.data ?? [])];
  for (let page = 2; page <= totalPages; page++) {
    const result = await loadPage(page);
    if (result.data?.totalPages !== totalPages) {
      throw new Error("The report changed while it was being exported; please retry");
    }
    items.push(...(result.data?.data ?? []));
  }
  return items;
}
