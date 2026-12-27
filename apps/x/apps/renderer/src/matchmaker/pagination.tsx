import { Button } from '@/components/kit/button';
import { NativeSelect } from '@/components/kit/input';
import { PAGE_SIZES, type usePagination } from './use-pagination';

export function Pager({ label, pagination, onChange }: {
  label: string;
  pagination: ReturnType<typeof usePagination>;
  onChange: () => void;
}) {
  const { start, page, pageCount, pageSize, total, setPage, setPageSize } = pagination;
  // A list that fits the smallest size has nothing to page.
  if (total <= PAGE_SIZES[0]) return null;
  const goTo = (next: number) => {
    setPage(next);
    onChange();
  };
  return <nav aria-label={label} className="flex flex-wrap items-center justify-between gap-2 text-sm">
    <span className="text-muted-foreground">{start + 1}–{Math.min(start + pageSize, total)} of {total}</span>
    <div className="flex flex-wrap items-center gap-2">
      <label className="flex items-center gap-2">
        <span>Per page</span>
        <NativeSelect size="sm" value={pageSize} onChange={(event) => {
          setPageSize(Number(event.target.value));
          onChange();
        }}>
          {PAGE_SIZES.map((size) => <option key={size} value={size}>{size}</option>)}
        </NativeSelect>
      </label>
      <Button variant="outline" size="sm" disabled={page === 1} onClick={() => goTo(page - 1)}>Previous</Button>
      <span>Page {page} of {pageCount}</span>
      <Button variant="outline" size="sm" disabled={page === pageCount} onClick={() => goTo(page + 1)}>Next</Button>
    </div>
  </nav>;
}
