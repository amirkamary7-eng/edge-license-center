import {
  CreditCard,
  Headphones,
  Home,
  Smartphone,
  UserRound,
} from 'lucide-react';
import type { ShellDictionary } from '../../i18n/dictionaries';
import { PRIMARY_TABS, type PrimaryTab } from '../../navigation/router';

export interface BottomNavProps {
  activeTab: PrimaryTab;
  onSelectTab: (tab: PrimaryTab) => void;
  labels: ShellDictionary['tabs'];
}

const TAB_ICONS: Record<PrimaryTab, typeof Home> = {
  home: Home,
  subscription: CreditCard,
  devices: Smartphone,
  support: Headphones,
  account: UserRound,
};

/**
 * Fixed 5-item mobile-first bottom navigation bar.
 * Respects Telegram safe-area bottom insets and expands cleanly on desktop viewports.
 */
export function BottomNav({ activeTab, onSelectTab, labels }: BottomNavProps) {
  return (
    <nav
      aria-label="Primary navigation"
      className="fixed bottom-0 inset-x-0 z-40 bg-[#080E18]/94 backdrop-blur-md border-t border-white/[0.08] edge-safe-bottom-bar"
    >
      <div className="w-full max-w-[1040px] mx-auto px-1 sm:px-4 grid grid-cols-5 h-[60px] items-center">
        {PRIMARY_TABS.map((tab) => {
          const Icon = TAB_ICONS[tab];
          const isActive = activeTab === tab;
          return (
            <button
              key={tab}
              type="button"
              onClick={() => onSelectTab(tab)}
              aria-current={isActive ? 'page' : undefined}
              data-tab={tab}
              className={`relative min-h-[48px] w-full flex flex-col items-center justify-center gap-1 rounded-xl transition-colors duration-150 select-none ${
                isActive
                  ? 'text-[#D4AF37]'
                  : 'text-[#9AA6BA] hover:text-[#F3F5F8]'
              }`}
            >
              {/* Subtle top active bar (no pill clutter or pulsing dots) */}
              <span
                aria-hidden="true"
                className={`absolute top-0 h-[2px] w-7 rounded-full transition-opacity duration-150 ${
                  isActive ? 'bg-[#D4AF37] opacity-100' : 'opacity-0'
                }`}
              />
              <Icon
                className="w-[20px] h-[20px] shrink-0"
                strokeWidth={isActive ? 2.15 : 1.75}
                aria-hidden="true"
              />
              <span className="text-[11px] font-medium leading-none whitespace-nowrap truncate max-w-full px-1">
                {labels[tab]}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
