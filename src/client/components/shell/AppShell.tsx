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
 * - Handles Telegram viewport stability and safe areas (`edge-viewport`, `edge-main-clearance`).
 * - Renders zero desktop sidebar on mobile; expands cleanly to `max-w-[1040px]` on desktop.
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
    <div className="edge-viewport bg-[#03060B] text-[#F3F5F8] flex flex-col">
      <PageHeader {...header} />

      {browserDevNotice ? (
        <div
          role="note"
          className="bg-[#0D1522] border-b border-white/[0.06] text-[#9AA6BA] text-xs"
        >
          <div className="w-full max-w-[1040px] mx-auto px-4 sm:px-6 py-2 flex items-center justify-between gap-2">
            <span className="truncate">{browserDevNotice}</span>
          </div>
        </div>
      ) : null}

      {offlineBannerText ? (
        <div
          role="alert"
          className="bg-[#EAB308]/10 border-b border-[#EAB308]/25 text-[#FDE047] text-xs"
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
