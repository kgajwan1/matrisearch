import { useState } from 'react';

export const PAGE_SIZES = [25, 50, 100] as const;

// 2026-12-26 (user request): long profile lists are paged to cut scrolling.
export function usePagination<T>(items: T[]) {
  const [requestedPage, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(PAGE_SIZES[0]);
  const pageCount = Math.max(1, Math.ceil(items.length / pageSize));
  // Clamped on read: deleting the only profile on the last page must not leave it blank.
  const page = Math.min(requestedPage, pageCount);
  const start = (page - 1) * pageSize;
  return {
    visible: items.slice(start, start + pageSize),
    start,
    page,
    pageCount,
    pageSize,
    total: items.length,
    setPage,
    setPageSize: (size: number) => {
      setPageSize(size);
      setPage(1);
    },
  };
}
