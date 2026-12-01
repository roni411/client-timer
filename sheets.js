'use strict';

// ═══════════════════════════════════════
//  CONFIG
// ═══════════════════════════════════════
const SHEETS_CONFIG = {
  CLIENT_ID:  '248217114537-j8nnjnqb8q5cd8oktaqc8cgjgl5v5ihs.apps.googleusercontent.com',
  SHEET_ID:   '1rwPa0q1qAOODU65ws29rCJAEAFPh4NmOI_CIPOZyOpY',
  SHEET_NAME: 'Sheet1',
  SCOPE:      'https://www.googleapis.com/auth/drive.file'
};

const API_BASE   = `https://sheets.googleapis.com/v4/spreadsheets/${SHEETS_CONFIG.SHEET_ID}`;
const BATCH_URL  = `https://sheets.googleapis.com/v4/spreadsheets/${SHEETS_CONFIG.SHEET_ID}:batchUpdate`;

// ═══════════════════════════════════════
//  AUTH STATE
// ═══════════════════════════════════════
let _token           = null;
let _tokenExpiry     = 0;
let _tokenClient     = null;
let _signedIn        = false;
let _sheetGid        = null; // numeric sheet ID for batchUpdate
let _refreshInterval = null;

// Called when token is about to expire or just expired — attempts silent renewal
function _tryRefreshIfNeeded() {
  if (_tokenClient && _token && _tokenExpiry - Date.now() < 5 * 60 * 1000) {
    _tokenClient.requestAccessToken({ prompt: '' });
  }
}

// Runs every 2 minutes; also fires immediately when the page becomes visible
function _startRefreshLoop() {
  if (_refreshInterval) clearInterval(_refreshInterval);
  _refreshInterval = setInterval(_tryRefreshIfNeeded, 2 * 60 * 1000);
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') _tryRefreshIfNeeded();
});

const Sheets = {

  onReauthNeeded: null, // set from outside — called when session expires mid-use

  // ── Init ──────────────────────────────
  init(onReady) {
    if (typeof google === 'undefined' || !google.accounts) {
      setTimeout(() => this.init(onReady), 100);
      return;
    }
    _tokenClient = google.accounts.oauth2.initTokenClient({
      client_id: SHEETS_CONFIG.CLIENT_ID,
      scope:     SHEETS_CONFIG.SCOPE,
      callback:  (resp) => {
        if (resp.error) { console.error('Auth error', resp); return; }
        _token       = resp.access_token;
        _tokenExpiry = Date.now() + (resp.expires_in - 60) * 1000;
        sessionStorage.setItem('ct_gtoken',  _token);
        sessionStorage.setItem('ct_gexpiry', String(_tokenExpiry));
        _startRefreshLoop();
        if (!_signedIn) {
          _signedIn = true;
          if (onReady) onReady(true);
        }
      }
    });

    // Restore token from session if still valid
    const t = sessionStorage.getItem('ct_gtoken');
    const e = parseInt(sessionStorage.getItem('ct_gexpiry') || '0');
    if (t && e > Date.now() + 30000) {
      _token       = t;
      _tokenExpiry = e;
      _signedIn    = true;
      _startRefreshLoop();
      if (onReady) onReady(true);
      return;
    }

    if (onReady) onReady(false); // not yet signed in
  },

  signIn() {
    if (!_tokenClient) return;
    _signedIn = false;
    _tokenClient.requestAccessToken({ prompt: 'select_account' });
  },

  isSignedIn() {
    return !!_token && _tokenExpiry > Date.now();
  },

  getToken() { return _token; },

  // ── Internal fetch ────────────────────
  async _fetch(url, opts = {}) {
    if (!_token) throw new Error('Not authenticated');

    const resp = await fetch(url, {
      ...opts,
      headers: {
        'Authorization': `Bearer ${_token}`,
        'Content-Type':  'application/json',
        ...(opts.headers || {})
      }
    });

    if (resp.status === 401) {
      // Token expired — clear state and ask user to sign in again
      _token       = null;
      _tokenExpiry = 0;
      _signedIn    = false;
      sessionStorage.removeItem('ct_gtoken');
      sessionStorage.removeItem('ct_gexpiry');
      if (_refreshInterval) { clearInterval(_refreshInterval); _refreshInterval = null; }
      if (this.onReauthNeeded) this.onReauthNeeded();
      throw new Error('פג תוקף החיבור — נא להתחבר מחדש');
    }

    if (!resp.ok) {
      const err = await resp.text();
      throw new Error(`Sheets API ${resp.status}: ${err}`);
    }
    return resp.status === 204 ? null : resp.json();
  },

  // ── Get numeric sheet ID (needed for row delete) ──
  async _getSheetGid() {
    if (_sheetGid !== null) return _sheetGid;
    const meta = await this._fetch(API_BASE);
    const sheet = meta.sheets.find(s => s.properties.title === SHEETS_CONFIG.SHEET_NAME);
    _sheetGid = sheet?.properties.sheetId ?? 0;
    return _sheetGid;
  },

  // ── Init headers in sheet ─────────────
  async initHeaders() {
    await this._fetch(
      `${API_BASE}/values/${SHEETS_CONFIG.SHEET_NAME}!A1:G1?valueInputOption=RAW`,
      {
        method: 'PUT',
        body:   JSON.stringify({ values: [['id','לקוח','פעילות','התחלה','סיום','משך_ms','ידני']] })
      }
    );
  },

  // ── Read all entries ──────────────────
  async readEntries() {
    const data = await this._fetch(
      `${API_BASE}/values/${SHEETS_CONFIG.SHEET_NAME}!A2:G`
    );
    const rows = data.values || [];
    return rows
      .map(r => ({
        id:         r[0] || '',
        client:     r[1] || '',
        activity:   r[2] || '',
        start:      r[3] || '',
        end:        r[4] || '',
        durationMs: parseInt(r[5]) || 0,
        manual:     r[6] === 'true'
      }))
      .filter(e => e.id && e.start)
      .sort((a, b) => new Date(b.start) - new Date(a.start));
  },

  // ── Append entry ──────────────────────
  async appendEntry(entry) {
    await this._fetch(
      `${API_BASE}/values/${SHEETS_CONFIG.SHEET_NAME}!A:G:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
      {
        method: 'POST',
        body:   JSON.stringify({
          values: [[
            String(entry.id),
            entry.client,
            entry.activity || '',
            entry.start,
            entry.end,
            String(entry.durationMs),
            String(entry.manual || false)
          ]]
        })
      }
    );
  },

  // ── Read clients (stored in Sheet1!I1) ─
  async readClients() {
    try {
      const data = await this._fetch(`${API_BASE}/values/${SHEETS_CONFIG.SHEET_NAME}!I1`);
      const cell = (data.values || [['']])[0][0] || '';
      return cell ? cell.split('\n').filter(Boolean) : [];
    } catch (e) {
      console.error('readClients failed:', e);
      return [];
    }
  },

  // ── Save clients (stored in Sheet1!I1) ─
  async saveClients(names) {
    await this._fetch(
      `${API_BASE}/values/${SHEETS_CONFIG.SHEET_NAME}!I1?valueInputOption=RAW`,
      { method: 'PUT', body: JSON.stringify({ values: [[names.join('\n')]] }) }
    );
  },

  // ── Delete entry by id ────────────────
  async deleteEntry(id) {
    // Find row index
    const data = await this._fetch(
      `${API_BASE}/values/${SHEETS_CONFIG.SHEET_NAME}!A:A`
    );
    const rows = data.values || [];
    let rowIndex = -1;
    for (let i = 1; i < rows.length; i++) {
      if (String(rows[i][0]) === String(id)) { rowIndex = i; break; }
    }
    if (rowIndex === -1) return;

    const gid = await this._getSheetGid();
    await this._fetch(BATCH_URL, {
      method: 'POST',
      body:   JSON.stringify({
        requests: [{
          deleteDimension: {
            range: {
              sheetId:    gid,
              dimension:  'ROWS',
              startIndex: rowIndex,
              endIndex:   rowIndex + 1
            }
          }
        }]
      })
    });
  }
};
