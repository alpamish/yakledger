import { describe, expect, it, vi } from "vitest";
import { fetchAllPages } from "@/lib/fetch-all-pages";

describe("fetchAllPages", () => {
  it("loads every page in order and returns the complete dataset", async () => {
    const loadPage = vi.fn(async (page: number) => ({
      data: {
        data: page === 1 ? ["a", "b"] : page === 2 ? ["c", "d"] : ["e"],
        totalPages: 3,
      },
    }));

    await expect(fetchAllPages(loadPage)).resolves.toEqual(["a", "b", "c", "d", "e"]);
    expect(loadPage.mock.calls.map(([page]) => page)).toEqual([1, 2, 3]);
  });

  it("fails closed when pagination metadata is missing", async () => {
    const loadPage = vi.fn(async () => ({ data: { data: ["first page"] } }));
    await expect(fetchAllPages(loadPage)).rejects.toThrow("Pagination metadata is missing");
    expect(loadPage).toHaveBeenCalledTimes(1);
  });

  it("fails when the page count changes during traversal", async () => {
    const loadPage = vi.fn(async (page: number) => ({
      data: { data: [page], totalPages: page === 1 ? 2 : 3 },
    }));
    await expect(fetchAllPages(loadPage)).rejects.toThrow("report changed");
    expect(loadPage).toHaveBeenCalledTimes(2);
  });

  it("returns an empty array for a valid zero-page result", async () => {
    const loadPage = vi.fn(async () => ({ data: { data: [], totalPages: 0 } }));
    await expect(fetchAllPages(loadPage)).resolves.toEqual([]);
    expect(loadPage).toHaveBeenCalledTimes(1);
  });
});
