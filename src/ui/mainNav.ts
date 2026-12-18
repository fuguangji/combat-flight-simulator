/**
 * Home navigation (Phase B): one entry per destination, defined as data so
 * the deduplication is testable. Previously the home screen had six buttons
 * plus a duplicate aircraft dropdown (hangar also selects the aircraft), a
 * separate encyclopedia entry (its aircraft list duplicated the hangar, and
 * its "equipment" / "missiles" categories listed the same ten weapons), and
 * a controls toggle floating outside any page. Now:
 *
 * - takeoff: free flight with the current aircraft + loadout
 * - missions: campaign chapter list (skeleton; content lands in Phase C)
 * - hangar: aircraft selection + model encyclopedia as tabs of one page
 * - loadout: per-station equipment selection
 * - tutorial: flight-school chapters
 * - settings: controls reference + display-panel toggles
 */
export type NavId = 'takeoff' | 'missions' | 'hangar' | 'loadout' | 'tutorial' | 'settings';

export interface NavItem {
  id: NavId;
  label: string;
  en: string;
  /** Sub-page element id, or null for the takeoff action itself. */
  pageId: string | null;
  primary?: boolean;
}

export const MAIN_NAV: readonly NavItem[] = [
  { id: 'takeoff', label: '起飛／自由飛行', en: 'TAKE OFF', pageId: null, primary: true },
  { id: 'missions', label: '任務', en: 'MISSIONS', pageId: 'missions-page' },
  { id: 'hangar', label: '機庫', en: 'HANGAR', pageId: 'hangar-page' },
  { id: 'loadout', label: '裝備', en: 'LOADOUT', pageId: 'equipment-page' },
  { id: 'tutorial', label: '教學', en: 'TUTORIAL', pageId: 'tutorial-page' },
  { id: 'settings', label: '設定', en: 'SETTINGS', pageId: 'settings-page' },
];
