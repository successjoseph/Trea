import { useEffect, useRef } from 'react';
import { bootUi, renderCurrentView } from '../ui/app.js';
import type { useAuthRouter } from '../auth/useAuthRouter.js';

type Router = ReturnType<typeof useAuthRouter>;

let uiBooted = false;

/**
 * The dashboard shell. React owns the header and the org switcher; the
 * sidebar's contents and every view are drawn by `src/ui/app.js` into the
 * empty containers below. Sidebar width (open or icon rail) and the phone
 * drawer are attributes on <html>, so React re-renders never reset them.
 */
export function LegacyShell({ router }: { router: Router }) {
    const selectRef = useRef<HTMLSelectElement>(null);

    useEffect(() => {
        if (uiBooted) {
            renderCurrentView();
            return;
        }
        uiBooted = true;
        bootUi();
    }, []);

    useEffect(() => {
        if (selectRef.current && router.activeOrgId) selectRef.current.value = router.activeOrgId;
    }, [router.activeOrgId]);

    const showSwitcher = router.memberships.length > 0;

    return (
        <div id="app-container" className="flex h-full overflow-hidden">
            <aside id="sidebar" className="side" aria-label="Sidebar" />
            <div id="sidebar-scrim" className="scrim" data-action="drawer:close" />

            <main className="flex-1 min-w-0 flex flex-col h-full overflow-hidden">
                <header className="hairline-b px-4 md:px-8 min-h-[64px] flex items-center justify-between gap-3 shrink-0">
                    <div className="flex items-center gap-2 min-w-0">
                        <button id="hamburger-btn" className="icon-btn menu-btn" data-action="drawer:open" aria-label="Open menu" aria-expanded="false" aria-controls="sidebar">
                            <svg className="icon icon-24" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16" /></svg>
                        </button>
                        <div id="welcome-msg" className="text-sm truncate flex items-center gap-2 min-w-0" />
                    </div>
                    <div className="flex gap-2 shrink-0 items-center">
                        {showSwitcher && (
                            <select
                                ref={selectRef}
                                aria-label="Switch organisation"
                                className="control !w-auto max-w-[11rem] !min-h-[36px] !py-1 text-sm"
                                defaultValue={router.activeOrgId ?? ''}
                                onChange={(e) => router.switchOrg(e.target.value)}
                            >
                                {router.memberships.map((m) => (
                                    <option key={m.orgId} value={m.orgId}>{m.name}</option>
                                ))}
                                <option value={router.NEW_ORG_VALUE}>+ Join or create</option>
                            </select>
                        )}
                        <button data-action="export:workbook" data-perm="data.export" title="Download everything as an Excel workbook" className="inline-flex items-center gap-2 min-h-[36px] px-3 rounded-[10px] border border-[color:var(--edge)] text-sm font-medium hover:bg-[color:var(--hairline)]">
                            <svg className="icon icon-16" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><path d="m7 10 5 5 5-5M12 15V3" /></svg>
                            <span className="hidden sm:inline">Export</span>
                            <span className="sr-only sm:hidden">Export</span>
                        </button>
                    </div>
                </header>

                <div id="view-root" className="flex-1 overflow-y-auto" />
            </main>
        </div>
    );
}
