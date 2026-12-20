/**
 * One functional icon set for interface controls (16 px grid,
 * 1.5 px strokes, currentColor). Every icon is decorative (`aria-hidden`):
 * the control that contains it always carries a visible label or an
 * accessible name, and a tooltip where the icon stands alone.
 */
import type { ReactNode } from 'react';

function Icon({ children, size = 16 }: { children: ReactNode; size?: number }) {
  return <svg className="ob-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" focusable="false"
    fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">{children}</svg>;
}

export const BackIcon = () => <Icon><path d="M10 3.5 5.5 8l4.5 4.5" /></Icon>;
export const ForwardIcon = () => <Icon><path d="M6 3.5 10.5 8 6 12.5" /></Icon>;
export const LocateIcon = () => <Icon><circle cx="8" cy="8" r="4.2" /><circle cx="8" cy="8" r="1.2" fill="currentColor" stroke="none" /><path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2" /></Icon>;
export const SettingsIcon = () => <Icon><circle cx="8" cy="8" r="2.1" /><path d="M8 1.8v1.6M8 12.6v1.6M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M1.8 8h1.6M12.6 8h1.6M3.6 12.4l1.1-1.1M11.3 4.7l1.1-1.1" /></Icon>;
export const RefreshIcon = () => <Icon><path d="M13 7.2A5 5 0 1 0 12 10.6" /><path d="M13.2 3.6v3.8H9.4" /></Icon>;
export const PanelLeftIcon = () => <Icon><rect x="2" y="2.5" width="12" height="11" rx="1.5" /><path d="M6 2.5v11" /></Icon>;
export const PanelRightIcon = () => <Icon><rect x="2" y="2.5" width="12" height="11" rx="1.5" /><path d="M10 2.5v11" /></Icon>;
export const LayoutIcon = () => <Icon><rect x="2" y="2.5" width="12" height="11" rx="1.5" /><path d="M5.5 2.5v11M10.5 2.5v11" /></Icon>;
export const CollapseLeftIcon = () => <Icon><path d="M9.5 4 5.5 8l4 4" /><path d="M12.5 3v10" /></Icon>;
export const CollapseRightIcon = () => <Icon><path d="M6.5 4l4 4-4 4" /><path d="M3.5 3v10" /></Icon>;
export const PlayIcon = () => <Icon><path d="M5 3.3v9.4L12.6 8z" fill="currentColor" stroke="none" /></Icon>;
export const PauseIcon = () => <Icon><path d="M5.2 3.5v9M10.8 3.5v9" strokeWidth="2" /></Icon>;
export const CalendarIcon = () => <Icon><rect x="2.5" y="3.5" width="11" height="10" rx="1.2" /><path d="M2.5 6.5h11M5.5 2v3M10.5 2v3" /></Icon>;
export const NowIcon = () => <Icon><path d="M3 7.4A5 5 0 1 1 4.2 11" /><path d="M2.8 4v3.6h3.6" /><path d="M8 5.3V8l1.9 1.2" /></Icon>;
export const OrbitFitIcon = () => <Icon><circle cx="8" cy="8" r="5.5" strokeDasharray="2.2 1.6" /><circle cx="8" cy="8" r="1.5" fill="currentColor" stroke="none" /><circle cx="12" cy="4.1" r="1.6" fill="currentColor" stroke="none" /></Icon>;
export const FitSystemIcon = () => <Icon><path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10" /></Icon>;
export const OrientationIcon = () => <Icon><path d="M8 2.5v11M2.5 10.5 8 8l5.5 2.5" /><path d="M6.3 4.2 8 2.5l1.7 1.7" /></Icon>;
export const CloseIcon = () => <Icon><path d="m4 4 8 8M12 4l-8 8" /></Icon>;
export const FocusBodyIcon = () => <Icon><circle cx="8" cy="8" r="3" /><path d="M8 1.8v2.4M8 11.8v2.4M1.8 8h2.4M11.8 8h2.4" /></Icon>;
export const RecordsIcon = () => <Icon><path d="M5 2.5h6v3.2a3 3 0 0 1-6 0z" /><path d="M5 4H2.8c0 1.8 1 2.8 2.4 3M11 4h2.2c0 1.8-1 2.8-2.4 3M8 8.7v2.6M5.6 13.5h4.8M6.4 11.3h3.2" /></Icon>;
export const InfoIcon = () => <Icon><circle cx="8" cy="8" r="6" /><path d="M8 7.2v3.8" /><circle cx="8" cy="4.9" r=".55" fill="currentColor" /></Icon>;
export const ChevronDownIcon = () => <Icon size={12}><path d="M4 6l4 4 4-4" /></Icon>;

/* Settings panel category strip (View, Camera, Exploration, Graphics, Data & storage, Community data, About). */
const SETTINGS_ICONS: Readonly<Record<string, ReactNode>> = {
  view: <><circle cx="8" cy="8" r="5.5" /><ellipse cx="8" cy="8" rx="5.5" ry="2" /></>,
  camera: <><rect x="2" y="4.5" width="9" height="7" rx="1.5" /><path d="m11 7.5 3-1.5v4l-3-1.5" /></>,
  exploration: <><circle cx="8" cy="8" r="5.5" /><path d="m10.6 5.4-1.4 3.8-3.8 1.4 1.4-3.8z" /></>,
  graphics: <><path d="M3 4.5h6M12 4.5h1M3 11.5h1M7 11.5h6" /><circle cx="10.5" cy="4.5" r="1.5" /><circle cx="5.5" cy="11.5" r="1.5" /></>,
  data: <><ellipse cx="8" cy="4" rx="5" ry="1.8" /><path d="M3 4v8c0 1 2.2 1.8 5 1.8s5-.8 5-1.8V4M3 8c0 1 2.2 1.8 5 1.8S13 9 13 8" /></>,
  community: <><circle cx="8" cy="8" r="5.5" /><path d="M2.5 8h11M8 2.5c-2 1.8-2 9.2 0 11M8 2.5c2 1.8 2 9.2 0 11" /></>,
  about: <><circle cx="8" cy="8" r="5.5" /><path d="M8 7.2v3.6" /><circle cx="8" cy="5.2" r=".6" fill="currentColor" stroke="none" /></>
};
export const SettingsCategoryIcon = ({ category }: { category: string }) => <Icon>{SETTINGS_ICONS[category]}</Icon>;
