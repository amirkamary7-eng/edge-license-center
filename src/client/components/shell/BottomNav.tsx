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
 * Floating Obsidian Glass 5-item bottom navigation dock.
 * - Rounded translucent capsule (`backdrop-blur-md`) hovering cleanly above bottom safe area.
 * - Respects Telegram safe-area bottom insets and maintains >=48px ergonomic targets.
 */
export function BottomNav({ activeTab, onSelectTab, labels }: BottomNavProps) {
  return (
    <nav
      aria-label="Primary navigation"
      data-testid="floating-glass-bottom-nav"
      className="fixed bottom-0 inset-x-0 z-40 pointer-events-none px-3 pb-2.5 edge-safe-bottom-bar"
    >
      <div className="pointer-events-auto w-full max-w-[540px] mx-auto rounded-2xl edge-glass-dock backdrop-blur-md grid grid-cols-5 h-[62px] px-1 items-center">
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
              className={`relative min-h-[48px] w-full flex flex-col items-center justify-center gap-1 px-0.5 rounded-xl transition-[color,background-color,transform] duration-150 active:scale-[0.96] select-none ${
                isActive
                  ? 'text-[var(--edge-gold)] bg-[#D4AF37]/10'
                  : 'text-[var(--edge-text-secondary)] hover:text-[var(--edge-text-primary)]'
              }`}
            >
              {/* Subtle top active accent bar */}
              <span
                aria-hidden="true"
                className={`absolute top-1 h-[2px] w-6 rounded-full transition-opacity duration-150 ${
                  isActive ? 'bg-[var(--edge-gold-solid)] opacity-100' : 'opacity-0'
                }`}
              />
              <Icon
                className="w-[19px] h-[19px] shrink-0"
                strokeWidth={isActive ? 2.2 : 1.75}
                aria-hidden="true"
              />
              <span className="text-[11px] font-medium leading-none whitespace-nowrap max-w-full">
                {labels[tab]}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
