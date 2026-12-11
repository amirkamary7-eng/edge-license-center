import { WifiOff } from 'lucide-react';
import type { ReactNode } from 'react';
import type { ShellDictionary } from '../../i18n/dictionaries';
import type { PrimaryTab } from '../../navigation/router';
import { BottomNav } from './BottomNav';
import { PageHeader, type PageHeaderProps } from './PageHeader';

export interface AppShellProps {
  header: PageHeaderProps;
  activeTab: PrimaryTab;
  onSelectTab: (tab: PrimaryTab) => void;
  tabLabels: ShellDictionary['tabs'];
  hideBottomNav?: boolean;
  transitionKey: string;
  browserDevNotice?: string | null;
  offlineBannerText?: string | null;
  children: ReactNode;
}

/**
 * Responsive mobile-first application shell for EDGE LICENSE CENTER.
 * - Adapts seamlessly between Pearl Light and Obsidian Glass Dark themes (`bg-[#03060B]` dark class).
 * - Renders floating BottomNav dock with safe-area bottom clearance.
 */
export function AppShell({
  header,
  activeTab,
  onSelectTab,
  tabLabels,
  hideBottomNav = false,
  transitionKey,
  browserDevNotice,
  offlineBannerText,
  children,
}: AppShellProps) {
  return (
    <div className="edge-viewport bg-[#F5F7FB] dark:bg-[#03060B] text-[var(--edge-text-primary)] flex flex-col">
      <PageHeader {...header} />

      {browserDevNotice ? (
        <div
          role="note"
          className="bg-[var(--edge-surface-2)] border-b border-[var(--edge-border-subtle)] text-[var(--edge-text-secondary)] text-xs"
        >
          <div className="w-full max-w-[1040px] mx-auto px-4 sm:px-6 py-2 flex items-center justify-between gap-2">
            <span className="truncate">{browserDevNotice}</span>
          </div>
        </div>
      ) : null}

      {offlineBannerText ? (
        <div
          role="alert"
          className="bg-[#EAB308]/10 border-b border-[#EAB308]/25 text-[var(--edge-warning)] text-xs"
        >
          <div className="w-full max-w-[1040px] mx-auto px-4 sm:px-6 py-2 flex items-center gap-2">
            <WifiOff className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>{offlineBannerText}</span>
          </div>
        </div>
      ) : null}

      <main
        className={`flex-1 w-full max-w-[1040px] mx-auto px-4 sm:px-6 pt-5 ${
          hideBottomNav ? 'pb-10 edge-safe-bottom-bar' : 'edge-main-clearance'
        }`}
      >
        <div key={transitionKey} className="edge-view-transition">
          {children}
        </div>
      </main>

      {!hideBottomNav ? (
        <BottomNav
          activeTab={activeTab}
          onSelectTab={onSelectTab}
          labels={tabLabels}
        />
      ) : null}
    </div>
  );
}
