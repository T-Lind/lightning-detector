import { HISTORY_LIMIT, formatRange, age, voltage, estimatedBatteryPercent, wifiQuality, mergeEvents, filterEvents, observationTime, EVENT_LABELS, stationView } from './presentation.js';
import { DashboardClient, AuthenticationError, SupersededRequest, ServiceError } from './dashboard-client.js';
import { renderDistancePlot, renderWeeklyActivity } from './trends-plot.js';

const $ = id => document.getElementById(id);
let storage, persistentStorage;
try { storage = window.sessionStorage; } catch { /* A private tab may block storage. */ }
try { persistentStorage = window.localStorage; } catch { /* Storage can be disabled. */ }
const client = new DashboardClient({ storage, persistentStorage });
const POLL_MS = 5000, FULL_CHECK_MS = 60000;
let current = null, rows = [], checkedAt = null, fullCheckAt = null, stale = false;
let wifiSubmitting = false, wifiFeedback = '';
let refreshing = false, loadingHistory = false, historyStarted = false;
let historyCursor = 4294967296, hasOlder = true, visibleCount = 20;
let trends = null, trendRequest = 0, trendsCheckedAt = null;

const fullDate = timestamp => timestamp ? new Date(timestamp * 1000).toLocaleString(undefined,
  { dateStyle: 'medium', timeStyle: 'short' }) : 'No report received';
const time = timestamp => new Date(timestamp * 1000).toLocaleTimeString(undefined,
  { hour: 'numeric', minute: '2-digit', second: '2-digit' });
const calendarDate = timestamp => new Date(timestamp * 1000).toLocaleDateString(undefined,
  { month: 'short', day: 'numeric', year: 'numeric' });
const matchingRows = () => filterEvents(rows, $('history-filter').value);

function refreshControls() {
  $('refresh').disabled = refreshing;
  $('refresh-label').textContent = refreshing ? 'Checking…' : 'Refresh';
  $('login-submit').disabled = refreshing;
  $('remember-browser').disabled = refreshing;
  $('login-submit').textContent = refreshing ? 'Opening…' : 'Open dashboard';
  $('login-form').setAttribute('aria-busy', String(refreshing));
}

function logout({ focus = true, forget = true } = {}) {
  client.clear({ forget });
  current = null; rows = []; checkedAt = null; fullCheckAt = null; stale = false;
  trends = null; trendsCheckedAt = null; trendRequest++;
  $('distance-plot').replaceChildren(); $('weekly-plot').replaceChildren(); $('weekly-counts').replaceChildren();
  $('plot-period').value = '24'; $('plot-error').hidden = true;
  wifiSubmitting = false; wifiFeedback = ''; $('wifi-form').reset(); $('wifi-settings').open = false;
  $('wifi-error').textContent = ''; renderWifi();
  refreshing = false; loadingHistory = false; historyStarted = false;
  historyCursor = 4294967296; hasOlder = true; visibleCount = 20;
  $('token').value = ''; $('token').type = 'password';
  $('reveal-token').textContent = 'Show'; $('reveal-token').setAttribute('aria-pressed', 'false');
  $('login-error').textContent = ''; $('error').hidden = true; $('history-error').hidden = true;
  $('history-filter').value = 'overview'; $('show-range-updates').checked = false;
  $('login').hidden = false; $('dashboard').hidden = true; $('signout').hidden = true;
  $('connection').textContent = 'Private dashboard'; $('connection').dataset.tone = 'neutral';
  $('dashboard').dataset.stale = 'false';
  refreshControls(); renderTable();
  if (focus) $('token').focus();
}

function handleAuth(error) {
  if (!(error instanceof AuthenticationError)) return false;
  logout();
  $('login-error').textContent = error.message;
  return true;
}

function setText(id, value) { $(id).textContent = value; }

function renderWifi() {
  $('wifi-settings').hidden = !current?.wifi;
  const change = current?.wifi?.change;
  const states = {
    pending: change?.can_cancel ? 'Waiting for the station to verify the new network. Keep the old network online.'
      : 'The station verified the new network. Keep the old network online until the station confirms it was saved.',
    applied: 'The station confirmed and saved the new network.',
    failed: 'The station could not verify or save the new network. It kept its previous settings.',
    expired: 'This request expired before confirmation. Check the station and try again.'
  };
  const message = states[change?.state] ?? (wifiFeedback || 'No recent Wi-Fi change.');
  if ($('wifi-status').textContent !== message) setText('wifi-status', message);
  $('wifi-fields').disabled = wifiSubmitting || change?.state === 'pending';
  $('wifi-cancel').hidden = !change?.can_cancel;
  $('wifi-cancel').disabled = wifiSubmitting;
}

function renderCheckTime() {
  setText('connection', stale ? 'Last check ' + new Date(checkedAt).toLocaleTimeString()
    : 'Dashboard checked ' + new Date(checkedAt).toLocaleTimeString());
  $('connection').dataset.tone = stale ? 'warning' : 'good';
}

function renderStation() {
  if (!current) return;
  const s = current, device = s.device, view = stationView(s, stale);
  $('dashboard').dataset.stale = String(stale);
  $('station-banner').dataset.tone = view.tone;
  document.querySelector('.activity-panel').dataset.tone = view.tone;
  setText('station-title', view.title); setText('station-description', view.description);
  setText('health', view.badge);
  $('health').className = 'badge' + (view.tone === 'warning' ? ' warning' : view.tone === 'neutral' ? ' neutral' : '');
  setText('label', s.label);
  document.title = s.label + ' · Local Lightning';
  setText('state', view.activity);
  setText('last', s.last_detection ? 'Last timed detection ' + age(s.last_detection, s.now)
    : 'No timed detections recorded in the past hour.');
  setText('count10', s.detections_10m ?? '—'); setText('count60', s.detections_1h ?? '—');
  setText('nearest', formatRange(s.nearest_distance_raw));
  setText('trend', s.trend === 'insufficient data' ? 'Not enough observations' : s.trend);
  setText('activity-note', view.available
    ? 'Counts reflect records received by this station. A quiet record is not an all-clear.'
    : 'Recorded counts are shown for reference. An unavailable station cannot confirm a quiet storm.');

  const raw = view.available ? s.latest_distance_raw : null;
  setText('range', formatRange(raw));
  setText('range-caption', raw !== null && raw !== undefined ? 'Latest timed estimate' : 'No current range estimate');
  setText('range-context', !view.available
    ? 'A working sensor and a recent timed observation are needed for a current estimate.'
    : raw === null || raw === undefined ? 'A range estimate appears after a timed lightning observation.'
    : 'Recorded ' + age(s.last_detection, s.now) + '. Range can vary between observations.');

  setText('device-id', device?.device_id ?? 'Awaiting first report');
  setText('report', age(device?.last_seen, s.now));
  setText('report-time', fullDate(device?.last_seen));
  setText('battery', voltage(s.battery_mv));
  const batteryPercent = estimatedBatteryPercent(s.battery_mv);
  setText('battery-percent', batteryPercent === null ? 'Unavailable' : '≈' + batteryPercent + '%');
  setText('rssi', Number.isFinite(device?.rssi) ? device.rssi + ' dBm' : '—');
  setText('wifi-quality', wifiQuality(device?.rssi));
  setText('storage', !device ? 'Unknown' : device.storage_ok ? 'Working' : 'Fault reported');
  $('storage').classList.toggle('warning', !!device && !device.storage_ok);
  setText('dropped', device ? (device.dropped_total ?? 0) + ' records lost to overflow' : 'No queue data');
  setText('faults', !device ? 'No health report has been received.'
    : !device.sensor_ok ? 'Last sensor check: unavailable. This is expected with the AS3935 disconnected; it can also indicate a sensor or wiring fault.'
    : 'Last sensor check: responding. Local storage: ' + (device.storage_ok ? 'working.' : 'fault reported.'));
  setText('firmware', device ? 'Firmware ' + device.firmware + ' · ' + (device.rejected_total ?? 0) + ' observations rejected by the device.' : '');
  $('untimed').hidden = !s.untimed_events;
  setText('untimed', s.untimed_events + ' lightning observation' + (s.untimed_events === 1 ? '' : 's')
    + ' arrived without a valid event time in the past hour. These do not count toward current activity.');
  renderCheckTime(); renderWifi();
}

function renderTable() {
  const body = $('history'), matches = matchingRows(), shown = matches.slice(0, visibleCount);
  body.replaceChildren();
  for (const event of shown) {
    const tr = document.createElement('tr');
    tr.className = Object.hasOwn(EVENT_LABELS, event.type) ? event.type : '';
    const when = observationTime(event);
    const values = [null, null, formatRange(event.distance_raw), event.energy ?? '—', voltage(event.battery_mv)];
    const labels = ['Time · local', 'Observation', 'Range', 'Energy · unitless', 'Voltage'];
    values.forEach((value, index) => {
      const td = document.createElement('td');
      td.dataset.label = labels[index];
      if (index === 0) {
        const primary = document.createElement('span'); primary.className = 'event-time';
        primary.textContent = when.timestamp ? (when.received ? 'Received ' : '') + time(when.timestamp) : 'Time unavailable';
        const secondary = document.createElement('span'); secondary.className = 'event-date';
        secondary.textContent = when.timestamp ? calendarDate(when.timestamp) : 'No timestamp supplied';
        td.append(primary, secondary);
        if (when.received) {
          const note = document.createElement('span'); note.className = 'event-secondary';
          note.textContent = 'Event time unavailable'; td.append(note);
        } else if (event.type === 'lightning' && Number.isFinite(event.received_at)) {
          const arrival = document.createElement('span'); arrival.className = 'event-secondary';
          const arrivalDate = calendarDate(event.received_at);
          arrival.textContent = 'Cloud received ' + (arrivalDate === calendarDate(when.timestamp) ? '' : arrivalDate + ' · ') + time(event.received_at);
          td.append(arrival);
        }
      } else if (index === 1) {
        const primary = document.createElement('span'); primary.className = 'event-type';
        primary.textContent = EVENT_LABELS[event.type] ?? 'Other observation';
        const secondary = document.createElement('span'); secondary.className = 'event-secondary';
        secondary.textContent = 'Record #' + event.seq; td.append(primary, secondary);
      } else td.textContent = value;
      tr.append(td);
    });
    body.append(tr);
  }
  if (!shown.length) {
    const tr = document.createElement('tr'); tr.className = 'empty-row';
    const td = document.createElement('td'); td.colSpan = 5; td.className = 'empty-cell';
    const heading = document.createElement('strong');
    heading.textContent = rows.length ? 'No matching observations loaded' : 'No observations loaded yet';
    const message = document.createElement('span');
    message.textContent = rows.length ? 'Try another filter or load older records.'
      : current?.device ? 'Older records may be outside the last hour. Check the stored history below.'
      : 'The first report will appear after the station is commissioned.';
    td.append(heading, message); tr.append(td); body.append(tr);
  }
  setText('history-count', shown.length + ' shown · ' + rows.length + ' loaded' +
    ($('history-filter').value !== 'all' ? ' · ' + matches.length + ' matching' : ''));
  $('export').disabled = rows.length === 0;
  const moreLoaded = matches.length > visibleCount;
  const atLimit = rows.length >= HISTORY_LIMIT;
  $('older').disabled = loadingHistory || (!moreLoaded && (!hasOlder || atLimit));
  setText('older', loadingHistory ? 'Loading…' : moreLoaded ? 'Show next 20 records'
    : atLimit ? 'Loaded record limit reached' : hasOlder ? 'Load older records' : 'No older records');
  $('history').setAttribute('aria-busy', String(loadingHistory));
  setText('history-note', atLimit
    ? 'Up to 2,000 records per tab. Export includes all loaded records.'
    : '30-day stored history · Export includes all loaded records.');
}

function renderPlots() {
  if (!trends) return;
  if (trends.hours === Number($('plot-period').value))
    renderDistancePlot($('distance-plot'), $('plot-note'), trends, trends.hours, $('show-range-updates').checked);
  renderWeeklyActivity($('weekly-plot'), $('weekly-counts'), trends.days);
  const total = trends.days.reduce((sum, day) => sum + day.lightning, 0);
  setText('weekly-note', total + ' recorded lightning observations over seven consecutive 24-hour intervals, ending ' + fullDate(trends.now) + '. Range updates are excluded. Times are local; these are rolling intervals, not calendar days.');
}

async function loadTrends() {
  if (!client.token) return;
  trendsCheckedAt = Date.now();
  const request = ++trendRequest, hours = Number($('plot-period').value);
  const revision = client.revision;
  $('plot-error').hidden = true;
  if (!trends || trends.hours !== hours) {
    $('distance-plot').replaceChildren(); setText('plot-note', 'Loading stored range observations…');
    setText('plot-inspection', 'Hover, tap or focus a marker for its time and range.');
  }
  $('distance-plot').setAttribute('aria-busy', 'true');
  try {
    const result = await client.request('/api/trends?hours=' + hours);
    if (request !== trendRequest) return;
    if (!result || result.hours !== hours || !Number.isFinite(result.now) ||
        !Array.isArray(result.ranges) || !Array.isArray(result.days) || result.days.length !== 7)
      throw new ServiceError('Charts could not be read. Try Refresh.');
    trends = result; renderPlots();
  } catch (error) {
    if (request !== trendRequest || error instanceof SupersededRequest || handleAuth(error)) return;
    setText('plot-error', error.message + (trends ? ' Charts were last checked ' + fullDate(trends.now) + '.' : ' Try Refresh.'));
    $('plot-error').hidden = false;
    if (!trends || trends.hours !== hours) setText('plot-note', 'Chart unavailable. Try Refresh.');
    setText('weekly-note', trends ? 'Cached weekly activity, last checked ' + fullDate(trends.now) + '. Refresh to retry.' : 'Weekly activity unavailable. Refresh to retry.');
  } finally {
    if (request === trendRequest && revision === client.revision) $('distance-plot').setAttribute('aria-busy', 'false');
  }
}

async function loadOlder() {
  if (!client.token || loadingHistory || !hasOlder || rows.length >= HISTORY_LIMIT) return;
  const revision = client.revision;
  loadingHistory = true; $('history-error').hidden = true; renderTable();
  try {
    const result = await client.request('/api/history?before=' + historyCursor);
    if (!Array.isArray(result.events)) throw new ServiceError('History could not be read. Try again.');
    rows = mergeEvents(rows, result.events);
    historyCursor = result.next_before ?? historyCursor;
    hasOlder = result.events.length === 200 && result.next_before !== null && result.next_before < 4294967296;
  } catch (error) {
    if (error instanceof SupersededRequest || handleAuth(error)) return;
    setText('history-error', error.message); $('history-error').hidden = false;
  } finally {
    if (revision === client.revision) { loadingHistory = false; renderTable(); }
  }
}

async function refresh({ focus = false, full = false } = {}) {
  if (!client.token || refreshing) return;
  const revision = client.revision;
  refreshing = true; refreshControls();
  try {
    const fast = !full && !stale && current?.revision && Date.now() - fullCheckAt < FULL_CHECK_MS;
    const s = await client.request('/api/status' + (fast ? '?after=' + encodeURIComponent(current.revision) : ''));
    if (fast && s?.unchanged === true) { checkedAt = Date.now(); renderCheckTime(); return; }
    if (!s || !Number.isFinite(s.now) || typeof s.label !== 'string' || !Array.isArray(s.events))
      throw new ServiceError('The station summary could not be read. Try again.');
    current = s; checkedAt = fullCheckAt = Date.now(); stale = false;
    rows = mergeEvents(rows, s.events);
    client.remember();
    setText('browser-access', client.persistence === 'browser' ? 'This browser is remembered. Sign out to forget it.'
      : client.rememberBrowser ? 'Browser storage is unavailable. Access is remembered only for this tab or page.'
      : 'Access is remembered only for this tab or page.');
    $('token').value = '';
    $('error').hidden = true; $('login-error').textContent = '';
    $('login').hidden = true; $('dashboard').hidden = false; $('signout').hidden = false;
    renderStation(); renderTable();
    if (full || Date.now() - trendsCheckedAt >= FULL_CHECK_MS) void loadTrends();
    if (focus) $('main').focus();
    if (!historyStarted) { historyStarted = true; void loadOlder(); }
  } catch (error) {
    if (error instanceof SupersededRequest || handleAuth(error)) return;
    if (current) {
      stale = true;
      setText('error', error.message + ' Readings below were last checked ' + new Date(checkedAt).toLocaleString() + '.');
      $('error').hidden = false; renderStation();
    } else {
      setText('login-error', error.message);
      $('connection').textContent = 'Connection unavailable'; $('connection').dataset.tone = 'warning';
    }
  } finally {
    if (revision === client.revision) { refreshing = false; refreshControls(); }
  }
}

$('login-form').addEventListener('submit', event => {
  event.preventDefault();
  const value = $('token').value.trim();
  if (refreshing) return;
  if (!value) { setText('login-error', 'Enter your dashboard token to continue.'); return; }
  client.useToken(value, { rememberBrowser: $('remember-browser').checked });
  void refresh({ focus: true });
});
$('reveal-token').addEventListener('click', () => {
  const show = $('token').type === 'password';
  $('token').type = show ? 'text' : 'password';
  $('reveal-token').textContent = show ? 'Hide' : 'Show';
  $('reveal-token').setAttribute('aria-pressed', String(show));
});
$('signout').addEventListener('click', () => { logout(); document.title = 'Local Lightning · Your station'; });
$('refresh').addEventListener('click', () => void refresh({ full: true }));
async function updateWifi(path, options) {
  const revision = client.revision;
  wifiSubmitting = true; renderWifi();
  wifiFeedback = ''; setText('wifi-error', '');
  try {
    const result = await client.request(path, options);
    if (current?.wifi) current.wifi.change = result.canceled ? null : result;
    if (result.canceled) wifiFeedback = 'Wi-Fi change canceled. The station kept its previous settings.';
    $('wifi-form').reset();
  } catch (error) {
    if (error instanceof SupersededRequest || handleAuth(error)) return;
    setText('wifi-error', error.message);
  } finally {
    if (revision === client.revision) { wifiSubmitting = false; renderWifi(); void refresh({ full: true }); }
  }
}
$('wifi-form').addEventListener('submit', event => {
  event.preventDefault();
  if (!current?.wifi || wifiSubmitting || current.wifi.change?.state === 'pending') return;
  const body = { ssid: $('wifi-ssid').value, password: $('wifi-password').value };
  $('wifi-password').value = '';
  void updateWifi('/api/wifi', { method: 'POST', body });
});
$('wifi-cancel').addEventListener('click', () => {
  const change = current?.wifi?.change;
  if (!change?.can_cancel || wifiSubmitting) return;
  void updateWifi('/api/wifi/' + encodeURIComponent(change.id), { method: 'DELETE' });
});
$('history-filter').addEventListener('change', () => { visibleCount = 20; renderTable(); });
$('plot-period').addEventListener('change', () => void loadTrends());
$('show-range-updates').addEventListener('change', () => {
  setText('plot-inspection', 'Hover, tap or focus a marker for its time and range.');
  renderPlots();
});
$('older').addEventListener('click', async () => {
  if (matchingRows().length > visibleCount) { visibleCount += 20; renderTable(); return; }
  await loadOlder();
  if (client.token) { visibleCount += 20; renderTable(); }
});
$('export').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify(rows, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob), anchor = document.createElement('a');
  const today = new Date();
  const localDay = [today.getFullYear(), String(today.getMonth() + 1).padStart(2, '0'), String(today.getDate()).padStart(2, '0')].join('-');
  anchor.href = url; anchor.download = 'lightning-history-' + localDay + '.json';
  document.body.append(anchor); anchor.click(); anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
document.addEventListener('visibilitychange', () => { if (!document.hidden) void refresh({ full: true }); });
window.addEventListener('resize', () => {
  renderPlots();
});
window.addEventListener('storage', event => {
  if (event.storageArea === persistentStorage && client.persistence === 'browser' &&
      (event.key === null || event.key === 'dashboard-token' && event.newValue !== client.token)) {
    logout({ forget: false });
    setText('login-error', 'Saved access changed in another tab. Sign in again to continue.');
  }
});
setInterval(() => { if (current && !document.hidden) void refresh(); }, POLL_MS);
renderTable();
if (client.token) void refresh();
