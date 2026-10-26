import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as email from '../../../knowledge/email/dispatcher.js';
import * as store from '../../../knowledge/email/store.js';

// Two background tasks on disk; the agent names one loosely.
vi.mock("../../../background-tasks/fileops.js", () => ({
    listTasks: async () => ({ items: [{ name: "Daily brief", slug: "daily-brief" }, { name: "Inbox sweep", slug: "inbox-sweep" }] }),
}));

import { appNavigationTools } from "./app.js";

const run = (input: Record<string, unknown>) =>
    (appNavigationTools["app-navigation"].execute as (i: Record<string, unknown>) => Promise<Record<string, unknown>>)(input);

// The app opens a task on the Background tasks page by its slug (2026-12-10):
// it had looked the name up in the old agent-schedule list and fell back to chat.
describe("app-navigation open-item bg-task", () => {
    it("names the task's slug, so the app can open it", async () => {
        expect(await run({ action: "open-item", kind: "bg-task", taskName: "daily brief" }))
            .toEqual({ success: true, action: "open-item", kind: "bg-task", taskName: "Daily brief", taskSlug: "daily-brief" });
    });

    it("refuses a task that isn't there", async () => {
        expect(await run({ action: "open-item", kind: "bg-task", taskName: "Weekly digest" }))
            .toMatchObject({ success: false });
    });
});

const readMail = (query?: string) => appNavigationTools['app-navigation'].execute({ action: 'read-view', view: 'email', query });

describe('mail view status', () => {
    beforeEach(() => {
        vi.spyOn(email, 'searchThreads').mockResolvedValue({ threads: [] });
        vi.spyOn(store, 'listImportantThreads').mockReturnValue({ threads: [], nextCursor: null, categoryCounts: {} });
    });
    afterEach(() => vi.restoreAllMocks());

    it.each(['User-rate limit exceeded. Retry after 2026-10-26T22:51:38.553Z', 'Email is not connected.'])('does not turn a provider error into an empty-mailbox success: %s', async (error) => {
        vi.mocked(email.searchThreads).mockResolvedValue({ threads: [], error });
        await expect(readMail('in:anywhere')).resolves.toMatchObject({ success: false, error, incomplete: true, source: 'live-mailbox-search' });
        expect(store.listImportantThreads).not.toHaveBeenCalled();
    });

    it('distinguishes a successful search with no matches from a failed search', async () => {
        const result = await readMail('from:sender@example.com');
        expect(result).toMatchObject({ success: true, source: 'live-mailbox-search', threads: [] });
        expect(result).not.toHaveProperty('error');
        expect(result).not.toHaveProperty('incomplete');
    });

    it('marks cached Important results as a subset rather than a live empty-inbox check', async () => {
        await expect(readMail()).resolves.toMatchObject({
            success: true,
            source: 'cached-important-inbox',
            threads: [],
            coverage: expect.stringContaining('An empty cache does not mean the mailbox is empty'),
        });
        expect(email.searchThreads).not.toHaveBeenCalled();
        expect(store.listImportantThreads).toHaveBeenCalledExactlyOnceWith({ limit: 15 });
    });

    it('preserves available threads while reporting partial retrieval failures', async () => {
        const error = 'Gmail search results are incomplete: one matching thread could not be retrieved.';
        vi.mocked(email.searchThreads).mockResolvedValue({ threads: [{ threadId: 'thread-1', threadUrl: 'https://mail.google.com/#all/thread-1', subject: 'Delivery', messages: [] }], error });
        await expect(readMail('newer_than:30d')).resolves.toMatchObject({ success: false, error, incomplete: true, threads: [{ threadId: 'thread-1', subject: 'Delivery' }] });
    });
});
