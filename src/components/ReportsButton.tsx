import { BarChartOutlined } from '@ant-design/icons';

// #273 — Reports, left of the balance eye in the top bar. Same icon-button
// treatment as the other top-bar buttons (.ak-header-icon-btn in global.css);
// ember (Selected) while on a Reports page.
export function ReportsButton() {
  const active = typeof location !== 'undefined' && location.pathname.startsWith('/reports');
  return (
    <button
      onClick={() => location.assign('/reports')}
      title="Reports"
      aria-label="Reports"
      aria-current={active ? 'page' : undefined}
      className="ak-header-icon-btn"
    >
      <BarChartOutlined />
    </button>
  );
}
