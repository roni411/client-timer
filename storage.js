'use strict';

const DRIVE_API    = 'https://www.googleapis.com/drive/v3/files';
const DRIVE_UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const FOLDER_NAME  = 'Client Timer';
const FILE_NAME    = 'client-timer-data.json';

const FileStore = {
  _folderId: null,
  _fileId:   null,
  _data:     null,

  async _apiFetch(url, opts = {}) {
    const token = Sheets.getToken();
    if (!token) throw new Error('Not authenticated');
    const resp = await fetch(url, {
      ...opts,
      headers: { 'Authorization': `Bearer ${token}`, ...(opts.headers || {}) }
    });
    if (resp.status === 401) {
      if (Sheets.onReauthNeeded) Sheets.onReauthNeeded();
      throw new Error('פג תוקף החיבור');
    }
    if (!resp.ok) throw new Error(`Drive API ${resp.status}: ${await resp.text()}`);
    const text = await resp.text();
    if (!text) return null;
    try { return JSON.parse(text); } catch { return text; }
  },

  async _ensureFolder() {
    if (this._folderId) return this._folderId;
    const cached = localStorage.getItem('ct_drive_folder');
    if (cached) { this._folderId = cached; return cached; }

    const q = `mimeType='application/vnd.google-apps.folder' and name='${FOLDER_NAME}' and trashed=false`;
    const res = await this._apiFetch(`${DRIVE_API}?q=${encodeURIComponent(q)}&fields=files(id)`);

    if (res.files && res.files.length > 0) {
      this._folderId = res.files[0].id;
    } else {
      const folder = await this._apiFetch(DRIVE_API, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: FOLDER_NAME, mimeType: 'application/vnd.google-apps.folder' })
      });
      this._folderId = folder.id;
    }
    localStorage.setItem('ct_drive_folder', this._folderId);
    return this._folderId;
  },

  async _ensureFile() {
    if (this._fileId) return this._fileId;
    const cached = localStorage.getItem('ct_drive_file');
    if (cached) { this._fileId = cached; return cached; }

    const folderId = await this._ensureFolder();
    const q = `name='${FILE_NAME}' and '${folderId}' in parents and trashed=false`;
    const res = await this._apiFetch(`${DRIVE_API}?q=${encodeURIComponent(q)}&fields=files(id)`);

    if (res.files && res.files.length > 0) {
      this._fileId = res.files[0].id;
    } else {
      this._fileId = await this._createFile(folderId);
    }
    localStorage.setItem('ct_drive_file', this._fileId);
    return this._fileId;
  },

  async _createFile(folderId) {
    const metadata = { name: FILE_NAME, parents: [folderId], mimeType: 'application/json' };
    const content  = JSON.stringify({ clients: [], entries: [] });
    const boundary = 'ct_boundary_x7f';
    const body = `--${boundary}\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: application/json\r\n\r\n${content}\r\n--${boundary}--`;

    const resp = await fetch(`${DRIVE_UPLOAD}?uploadType=multipart`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${Sheets.getToken()}`,
        'Content-Type': `multipart/related; boundary=${boundary}`
      },
      body
    });
    if (!resp.ok) throw new Error(`Create file failed: ${resp.status}`);
    const data = await resp.json();
    return data.id;
  },

  async _load() {
    const fileId = await this._ensureFile();
    const data = await this._apiFetch(`${DRIVE_API}/${fileId}?alt=media`);
    this._data = (data && typeof data === 'object') ? data : { clients: [], entries: [] };
    if (!this._data.clients) this._data.clients = [];
    if (!this._data.entries) this._data.entries = [];
  },

  async _save() {
    const fileId = await this._ensureFile();
    const resp = await fetch(`${DRIVE_UPLOAD}/${fileId}?uploadType=media`, {
      method: 'PATCH',
      headers: {
        'Authorization': `Bearer ${Sheets.getToken()}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(this._data)
    });
    if (!resp.ok) throw new Error(`Save failed: ${resp.status}`);
  },

  async init() {
    if (!Sheets.isSignedIn()) return 'need-signin';
    await this._load();
    return 'ready';
  },

  async readEntries() {
    return (this._data.entries || [])
      .filter(e => e.id && e.start)
      .sort((a, b) => new Date(b.start) - new Date(a.start));
  },

  async appendEntry(entry) {
    this._data.entries.push(entry);
    await this._save();
  },

  async deleteEntry(id) {
    this._data.entries = this._data.entries.filter(e => String(e.id) !== String(id));
    await this._save();
  },

  async readClients() {
    return this._data.clients || [];
  },

  async saveClients(names) {
    this._data.clients = names;
    await this._save();
  }
};
